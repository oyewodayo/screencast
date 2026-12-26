import { describe, expect, it } from "vitest";
import {
  buildDeclusteredSceneData,
  extractElementFxBadges,
  resolveActiveSequenceTarget,
  stageElementDisplayName,
} from "./TimelineSceneElementsPanel";
import {
  clearElementChangesInBeat,
  removeDeclusteredFxFromScene,
  setBeatBackgroundTransition,
  setBeatTransitionKind,
  setElementDelay,
  setElementEasing,
  toggleElementQuickLoop,
  toggleElementQuickSurfaceFx,
} from "./TimelineContextMenu";
import type { StageElement, StageScene } from "../../utils/stage/stageTypes";
import { defaultStageProps } from "../../utils/stage/stageTypes";
import type { Clip } from "../../utils/videoEditTypes";

function makeTestScene(overrides: Partial<StageScene> = {}): StageScene {
  const elDevice: StageElement = {
    id: "el-device",
    kind: "device",
    name: "Briefcast Studio",
    device: { style: "studio", screenSrc: "studio.png", glint: true },
    sheen: { enabled: true },
    delay: 0.25,
    props: defaultStageProps({ x: 200, y: 120, width: 1200, height: 700, visible: false, rotateY: -6 }),
  };
  const elPath: StageElement = {
    id: "el-path",
    kind: "path",
    name: "Blue Ribbon",
    path: {
      points: [
        { x: 0, y: 0.5 },
        { x: 1, y: 0.5 },
      ],
      thickness: 16,
    },
    easing: "expoOut",
    props: defaultStageProps({ x: 0, y: 200, width: 1920, height: 400, color: "#2563eb", trimStart: 0, trimEnd: 1 }),
  };
  const elTitle: StageElement = {
    id: "el-title",
    kind: "text",
    textReveal: { by: "word", style: "rise" },
    loops: [{ kind: "float", amount: 8, period: 3 }],
    props: defaultStageProps({ x: 300, y: 80, width: 900, height: 120, text: "One Local Studio", color: "#111827" }),
  };

  return {
    id: "sc-kinetic-4",
    name: "Kinetic 4 · Briefcast 3D",
    startTime: 10,
    width: 1920,
    height: 1080,
    background: { kind: "color", color: "#f8fafc", pattern: "dots" },
    elements: [elPath, elDevice, elTitle],
    beats: [
      { id: "b1", hold: 1.5, changes: {}, sound: "whoosh" },
      {
        id: "b2",
        hold: 1.5,
        changes: { "el-device": { visible: true, rotateY: 4 } },
        camera: { zoom: 1.08 },
        background: { kind: "color", color: "#0b0f19", pattern: "scanlines" },
        bgTransition: "cut",
        sound: "boom",
      },
      {
        id: "b3",
        hold: 1.0,
        changes: { "el-path": { visible: false } },
        sound: "none",
      },
    ],
    spring: "smooth",
    stagger: 0.05,
    beatSound: "pop",
    ...overrides,
  };
}

describe("TimelineSceneElementsPanel pure helpers", () => {
  it("resolves active sequence clip prioritizing selectedSceneId -> selectedClipIds -> playhead", () => {
    const scene = makeTestScene();
    const clips: Clip[] = [
      { id: "c1", sourcePath: "intro.mp4", start: 0, end: 5 },
      { id: "c2", sourcePath: "blank.mp4", start: 0, end: 4, sceneId: scene.id },
    ];
    const outputStarts = [0, 5];
    const clipDurations = [5, 4];

    // 1. Playhead inside clip 1 -> resolves regular clip
    const atIntro = resolveActiveSequenceTarget({
      clips,
      selectedClipIds: [],
      selectedSceneId: null,
      currentOutputTime: 2.2,
      outputStarts,
      clipDurations,
      scenes: [scene],
    });
    expect(atIntro?.clip?.id).toBe("c1");
    expect(atIntro?.scene).toBeNull();
    expect(atIntro?.title).toBe("intro.mp4");

    // 2. Explicit selectedSceneId overrides playhead position
    const byScene = resolveActiveSequenceTarget({
      clips,
      selectedClipIds: ["c1"],
      selectedSceneId: scene.id,
      currentOutputTime: 1.0,
      outputStarts,
      clipDurations,
      scenes: [scene],
    });
    expect(byScene?.scene?.id).toBe(scene.id);
    expect(byScene?.clip?.id).toBe("c2");
    expect(byScene?.startTime).toBe(5);
    expect(byScene?.duration).toBe(4);

    // 3. Explicit selectedClipIds pointing to scene clip resolves its inline scene
    const byClip = resolveActiveSequenceTarget({
      clips,
      selectedClipIds: ["c2"],
      selectedSceneId: null,
      currentOutputTime: 0.5,
      outputStarts,
      clipDurations,
      scenes: [scene],
    });
    expect(byClip?.scene?.id).toBe(scene.id);
    expect(byClip?.title).toBe("Kinetic 4 · Briefcast 3D");

    // 4. preferPlayhead: true (during playback/scrubbing) follows the playhead even when another scene is selected
    const scene2 = makeTestScene({ id: "sc-kinetic-5", name: "Kinetic 5 · Pastel Cards", startTime: 9 });
    const multiClips: Clip[] = [
      { id: "c1", sourcePath: "intro.mp4", start: 0, end: 5 },
      { id: "c2", sourcePath: "blank.mp4", start: 0, end: 4, sceneId: scene.id },
      { id: "c3", sourcePath: "blank.mp4", start: 0, end: 4, sceneId: scene2.id },
    ];
    const followingOnScene2 = resolveActiveSequenceTarget({
      clips: multiClips,
      selectedClipIds: ["c2"],
      selectedSceneId: scene.id,
      currentOutputTime: 10.5,
      outputStarts: [0, 5, 9],
      clipDurations: [5, 4, 4],
      scenes: [scene, scene2],
      preferPlayhead: true,
    });
    expect(followingOnScene2?.scene?.id).toBe("sc-kinetic-5");
    expect(followingOnScene2?.title).toBe("Kinetic 5 · Pastel Cards");
  });

  it("declusters beats, sounds, FX, element spans (with delay), and beat keyframes", () => {
    const scene = makeTestScene();
    const data = buildDeclusteredSceneData(scene, 10);

    expect(data.sceneTitle).toBe("Kinetic 4 · Briefcast 3D");
    expect(data.totalDuration).toBeCloseTo(4.0, 5);

    // Beats: B1 (10..11.5), B2 (11.5..13.0 with 108% zoom & CRT Cut), B3 (13.0..14.0)
    expect(data.beats).toHaveLength(3);
    expect(data.beats[0]).toMatchObject({ label: "B1", startSec: 10, endSec: 11.5, sound: "whoosh" });
    expect(data.beats[1]).toMatchObject({
      label: "B2",
      startSec: 11.5,
      endSec: 13.0,
      zoomLabel: "108%",
      bgBadge: "CRT · Cut",
      sound: "boom",
    });
    expect(data.beats[2].sound).toBeNull(); // silenced by sound: "none"

    // Sounds: only beats 0 and 1 emit SFX (beat 2 has "none")
    expect(data.sounds.map((s) => s.sound)).toEqual(["whoosh", "boom"]);
    expect(data.sounds[1].atSec).toBeCloseTo(11.5, 5);

    // FX items include backdrop, camera zoom, and notable element surface/motion FX
    const fxLabels = data.fxItems.map((f) => f.label);
    expect(fxLabels).toContain("CRT Flip");
    expect(fxLabels).toContain("Zoom 108%");
    expect(fxLabels).toContain("3D Glint");
    expect(fxLabels).toContain("Path Trim");
    expect(fxLabels).toContain("Word rise");

    // Elements are ordered top-to-bottom (reverse of scene.elements)
    expect(data.elements.map((e) => e.element.id)).toEqual(["el-title", "el-device", "el-path"]);

    // Device enters in beat 1 (11.5s) with +0.25s delay -> rawStartSec=11.5, startSec=11.75, endSec=14.0
    const deviceRow = data.elements.find((e) => e.element.id === "el-device")!;
    expect(deviceRow.visibleBeatIndices).toEqual([1, 2]);
    expect(deviceRow.spans).toHaveLength(1);
    expect(deviceRow.spans[0].rawStartSec).toBeCloseTo(11.5, 5);
    expect(deviceRow.spans[0].startSec).toBeCloseTo(11.75, 5);
    expect(deviceRow.spans[0].endSec).toBeCloseTo(14.0, 5);
    expect(deviceRow.keyframes.map((k) => k.beatIndex)).toEqual([1]);
    expect(deviceRow.fxBadges).toEqual(expect.arrayContaining(["Glint", "Sheen", "3D"]));

    // Path is visible in beats 0 and 1, hidden in beat 2 -> span 10..13.0, keyframes at beat 0 & beat 2
    const pathRow = data.elements.find((e) => e.element.id === "el-path")!;
    expect(pathRow.visibleBeatIndices).toEqual([0, 1]);
    expect(pathRow.spans[0].startSec).toBeCloseTo(10, 5);
    expect(pathRow.spans[0].endSec).toBeCloseTo(13.0, 5);
    expect(pathRow.keyframes.map((k) => k.beatIndex)).toEqual([0, 2]);
  });

  it("produces readable fallback element names and FX badges", () => {
    const unnamedText: StageElement = {
      id: "t1",
      kind: "text",
      props: defaultStageProps({ text: "  Hello   Briefcast  " }),
    };
    expect(stageElementDisplayName(unnamedText)).toBe("Hello Briefcast");

    const unnamedDevice: StageElement = {
      id: "d1",
      kind: "device",
      device: { style: "macbook", screenSrc: "a.png", glint: true },
      fx: { shockwave: true, chromatic: 4 },
      props: defaultStageProps(),
    };
    expect(stageElementDisplayName(unnamedDevice)).toBe("Device · Macbook");
    expect(extractElementFxBadges(unnamedDevice)).toEqual(
      expect.arrayContaining(["Glint", "Shockwave", "Chromatic"])
    );
  });

  it("applies right-click context menu mutations cleanly and non-destructively", () => {
    const scene = makeTestScene();

    // Clear keyframe changes on beat 1 for el-device
    const cleared = clearElementChangesInBeat(scene, 1, "el-device");
    expect(cleared.beats[1].changes["el-device"]).toBeUndefined();

    // Adjust delay & easing
    const delayed = setElementDelay(scene, "el-title", 0.35);
    expect(delayed.elements.find((e) => e.id === "el-title")?.delay).toBe(0.35);
    expect(setElementDelay(delayed, "el-title", 0).elements.find((e) => e.id === "el-title")?.delay).toBeUndefined();

    const eased = setElementEasing(scene, "el-title", "backOut");
    expect(eased.elements.find((e) => e.id === "el-title")?.easing).toBe("backOut");
    expect(setElementEasing(eased, "el-title", "spring").elements.find((e) => e.id === "el-title")?.easing).toBeUndefined();

    // Toggle quick loop & surface FX
    const withPulse = toggleElementQuickLoop(scene, "el-path", "pulse");
    expect(withPulse.elements.find((e) => e.id === "el-path")?.loops?.some((l) => l.kind === "pulse")).toBe(true);
    const withoutPulse = toggleElementQuickLoop(withPulse, "el-path", "pulse");
    expect(withoutPulse.elements.find((e) => e.id === "el-path")?.loops).toBeUndefined();

    const toggledGlint = toggleElementQuickSurfaceFx(scene, "el-device", "glint");
    expect(toggledGlint.elements.find((e) => e.id === "el-device")?.device?.glint).toBe(false);

    // Backdrop transition toggle
    const fadeBeat = setBeatBackgroundTransition(scene, 1, "fade");
    expect(fadeBeat.beats[1].bgTransition).toBe("fade");

    // Remove declustered FX chips directly from scene
    const data = buildDeclusteredSceneData(scene, 10);
    const glintFx = data.fxItems.find((f) => f.label === "3D Glint")!;
    const noGlint = removeDeclusteredFxFromScene(scene, glintFx);
    expect(noGlint.elements.find((e) => e.id === "el-device")?.device?.glint).toBe(false);

    const camFx = data.fxItems.find((f) => f.category === "camera")!;
    const noCam = removeDeclusteredFxFromScene(scene, camFx);
    expect(noCam.beats[1].camera).toBeUndefined();

    const crtFx = data.fxItems.find((f) => f.label === "CRT Flip")!;
    const noCrt = removeDeclusteredFxFromScene(scene, crtFx);
    expect(noCrt.beats[1].background).toBeUndefined();

    const trimFx = data.fxItems.find((f) => f.label === "Path Trim")!;
    const noTrim = removeDeclusteredFxFromScene(scene, trimFx);
    expect(noTrim.elements.find((e) => e.id === "el-path")?.props.trimEnd).toBeUndefined();

    // Phase 1 Cinetic FX: beat transition, rack focus, and light spill surface into declustered FX and remove cleanly
    const withCinetic = toggleElementQuickSurfaceFx(
      setBeatTransitionKind(
        {
          ...scene,
          beats: scene.beats.map((b, i) => (i === 1 ? { ...b, rackFocus: { targetId: "el-device", blur: 10 } } : b)),
        },
        1,
        "halftone"
      ),
      "el-device",
      "lightSpill"
    );
    const cineticData = buildDeclusteredSceneData(withCinetic, 10);
    const trFx = cineticData.fxItems.find((f) => f.label === "Halftone")!;
    const rfFx = cineticData.fxItems.find((f) => f.label === "Rack Focus")!;
    const spillFx = cineticData.fxItems.find((f) => f.label === "Light Spill")!;
    expect(trFx).toBeDefined();
    expect(rfFx).toBeDefined();
    expect(spillFx).toBeDefined();
    expect(removeDeclusteredFxFromScene(withCinetic, trFx).beats[1].transition).toBeUndefined();
    expect(removeDeclusteredFxFromScene(withCinetic, rfFx).beats[1].rackFocus).toBeUndefined();
    expect(removeDeclusteredFxFromScene(withCinetic, spillFx).elements.find((e) => e.id === "el-device")?.fx?.lightSpill).toBeUndefined();
  });
});
