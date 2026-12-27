 import { beforeEach, describe, expect, it } from "vitest";
import { compileStage, sampleStage, sampleStageBackground, sampleStageCamera, sampleStageRackFocus, sampleStageTransition, stageIsMoving, stageTextStates } from "./stageEngine";
import {
  addBeat,
  addElement,
  addInlineSentenceToScene,
  addPassingBurstToScene,
  addSplitInvertHeadlineToScene,
  applyMatchCutHandoff,
  autoShapeTextColor,
  createMatchCutLink,
  defaultShapeTextLook,
  distributeElements,
  duplicateBeat,
  elementInBeat,
  fitElementToStage,
  frameElementCamera,
  isLightStageBackground,
  makeDeviceElement,
  makePathElement,
  makeShapeElement,
  makeStageScene,
  refitSceneToWidth,
  reorderBeat,
  replaceElementShapeForm,
  replaceElementWithImage,
  resolvedBeatBackground,
  resolvedBeatCamera,
  sceneDuration,
  setBeatBackground,
  setBeatCamera,
  setBeatSound,
  setElementProps,
  wrapElementInDevice,
} from "./stageEditing";
import { STAGE_TEMPLATES, applyTemplateToScene, stageBackgroundCss } from "./stageTemplates";
import { assignGlyphIds } from "./stageTextMorph";
import { layoutBeat, StageMeasure } from "./stageLayout";
import { titleFont } from "../titleFonts";
import {
  applyUserSceneTemplate,
  deleteUserSceneTemplate,
  loadUserSceneTemplates,
  saveUserSceneTemplate,
  subscribeUserSceneTemplates,
} from "./stageUserTemplates";
import { stageSoundCues } from "./stageSounds";
import { parseOutlineText, sceneFromOutline, sceneFromWhiteboardMindmap } from "./stageImport";
import { STAGE_HEIGHT, type StageElement } from "./stageTypes";
import { KINETIC_LAUNCH_TEMPLATES } from "../../editor/magic/promoTemplates";
import { createDefaultWhiteboardEdge, createDefaultWhiteboardNode, WHITEBOARD_SCHEMA_VERSION, type WhiteboardDocument } from "../whiteboardTypes";

describe("Stage Pro Upgrades", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, String(v));
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
        clear: () => store.clear(),
      },
    });
  });

  it("builds and compiles all 14 studio & pro templates cleanly for 16:9 and 9:16", () => {
    expect(STAGE_TEMPLATES.length).toBe(14);
    expect(STAGE_TEMPLATES.filter((t) => t.pro).length).toBe(6);
    for (const tpl of STAGE_TEMPLATES) {
      for (const width of [1920, 607.5]) {
        const sc = tpl.build({ width, startTime: 2.5 });
        expect(sc.width).toBe(width);
        expect(sc.height).toBe(STAGE_HEIGHT);
        expect(sc.elements.length).toBeGreaterThan(0);
        for (const el of sc.elements) {
          if (el.textLook?.fontFamily) {
            expect(titleFont(el.textLook.fontFamily), `font ${el.textLook.fontFamily} in ${tpl.id}`).not.toBeNull();
          }
        }
        expect(sc.beats.length).toBe(tpl.beatCount);
        expect(sceneDuration(sc)).toBeGreaterThan(0.5);
        const compiled = compileStage(sc);
        expect(compiled.duration).toBeCloseTo(sceneDuration(sc), 5);
        const sampled = sampleStage(compiled, 0.5);
        expect(sampled.length).toBeGreaterThan(0);
      }
    }

    const base = makeStageScene({ startTime: 7.25, frameWidth: 1920, frameHeight: 1080 });
    const applied = applyTemplateToScene(base, "kpi-counter");
    expect(applied.id).toBe(base.id);
    expect(applied.startTime).toBe(7.25);
    expect(applied.width).toBe(1920);
    expect(applied.channels?.length).toBe(1);
  });

  it("saves, loads, applies (with fresh IDs & aspect rescale), and deletes custom user templates", () => {
    const base = applyTemplateToScene(
      makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 }),
      "kinetic-intro"
    );
    const saved = saveUserSceneTemplate("My Channel Intro", base);
    expect(saved.length).toBe(1);
    expect(loadUserSceneTemplates()[0].name).toBe("My Channel Intro");

    const verticalTarget = makeStageScene({ startTime: 4, frameWidth: 1080, frameHeight: 1920 });
    const applied = applyUserSceneTemplate(verticalTarget, saved[0]);
    expect(applied.id).toBe(verticalTarget.id);
    expect(applied.startTime).toBe(4);
    expect(applied.width).toBe(verticalTarget.width);
    expect(applied.elements[0].id).not.toBe(base.elements[0].id);
    expect(applied.beats[0].id).not.toBe(base.beats[0].id);

    const afterDelete = deleteUserSceneTemplate(saved[0].id);
    expect(afterDelete.length).toBe(0);
  });

  it("springs virtual camera smoothly between beats and flags stageIsMoving", () => {
    let sc = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    sc = addBeat(sc, 0, 2).scene;
    sc = addBeat(sc, 1, 2).scene;
    sc = setBeatCamera(sc, 1, { zoom: 1.8, panX: 160, panY: -80, tilt: 4.5 });
    // Beat 2 inherits Beat 1 until explicitly reset
    expect(resolvedBeatCamera(sc, 2).zoom).toBe(1.8);
    // Explicitly resetting Beat 2 returns to neutral 100%
    sc = setBeatCamera(sc, 2, null);
    expect(resolvedBeatCamera(sc, 2)).toEqual({ zoom: 1, panX: 0, panY: 0, tilt: 0 });

    const compiled = compileStage(sc);
    const atBeat0 = sampleStageCamera(compiled, 0.5);
    expect(atBeat0.zoom).toBeCloseTo(1, 3);
    expect(atBeat0.moving).toBe(false);

    // Just before Beat 1 (starts at 3.0s), pending camera move is detected by stageIsMoving
    expect(stageIsMoving(compiled, 2.95, 3.05)).toBe(true);

    // Mid-transition into Beat 1
    const mid = sampleStageCamera(compiled, 3.15);
    expect(mid.moving).toBe(true);
    expect(mid.zoom).toBeGreaterThan(1.05);
    expect(mid.zoom).toBeLessThan(1.85);

    // Settled in Beat 1
    const settled = sampleStageCamera(compiled, 4.8);
    expect(settled.zoom).toBeCloseTo(1.8, 2);
    expect(settled.panX).toBeCloseTo(160, 1);
    expect(settled.panY).toBeCloseTo(-80, 1);
    expect(settled.tilt).toBeCloseTo(4.5, 1);

    // Frame helper centers on an arbitrary rect with sane zoom
    const framed = frameElementCamera(sc, { x: 1200, y: 600, width: 400, height: 200 });
    expect(framed.zoom).toBeGreaterThan(1.2);
    expect(framed.panX).toBe(1400 - sc.width / 2);
    expect(framed.panY).toBe(700 - STAGE_HEIGHT / 2);
  });

  it("classifies light vs dark gradient & solid backgrounds and builds CSS previews", () => {
    expect(isLightStageBackground({ kind: "none" })).toBe(false);
    expect(isLightStageBackground({ kind: "color", color: "#f2f1ee" })).toBe(true);
    expect(isLightStageBackground({ kind: "color", color: "#0f172a" })).toBe(false);
    expect(isLightStageBackground({ kind: "gradient", from: "#f8fafc", to: "#e2e8f0" })).toBe(true);
    expect(isLightStageBackground({ kind: "gradient", from: "#0f172a", to: "#134e4a" })).toBe(false);
    expect(stageBackgroundCss({ kind: "gradient", from: "#111111", to: "#222222", radial: true })).toContain("radial-gradient");

    // Animated gradient motion, drifting grid/dots, and film grain trigger stageIsMoving for continuous frames
    const staticScene = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    expect(stageIsMoving(compileStage(staticScene), 2.5)).toBe(false);
    const animGrad = { ...staticScene, background: { kind: "gradient" as const, from: "#0f172a", to: "#134e4a", motion: 0.4 } };
    expect(stageIsMoving(compileStage(animGrad), 2.5)).toBe(true);
    const driftGrid = { ...staticScene, background: { kind: "color" as const, color: "#0f172a", pattern: "grid" as const, patternDrift: 24 } };
    expect(stageIsMoving(compileStage(driftGrid), 2.5)).toBe(true);
    const grainy = { ...staticScene, background: { kind: "color" as const, color: "#0f172a", grain: 0.25 } };
    expect(stageIsMoving(compileStage(grainy), 2.5)).toBe(true);
  });

  it("produces sorted CutCues for beat SFX respecting defaults and per-beat overrides", () => {
    let sc = makeStageScene({ startTime: 5, frameWidth: 1920, frameHeight: 1080 });
    sc = { ...sc, beatSound: "pop" };
    sc = addBeat(sc, 0, 2).scene;
    sc = addBeat(sc, 1, 2).scene;
    sc = setBeatSound(sc, 1, "none"); // silence beat 1
    sc = setBeatSound(sc, 2, "whoosh"); // override beat 2

    const cues = stageSoundCues([sc]);
    expect(cues.length).toBe(2);
    expect(cues[0].soundId).toBe("builtin:pop");
    expect(cues[0].at).toBeCloseTo(5, 4);
    expect(cues[1].soundId).toBe("builtin:whoosh");
    expect(cues[1].at).toBeCloseTo(10, 4);
    expect(cues[1].start).toBeLessThan(cues[1].at); // whoosh has lead time
  });

  it("imports Markdown outlines and Whiteboard Mind Maps into multi-beat animated scenes", () => {
    const parsed = parseOutlineText("# Launch Plan\n- Build core engine\n- Add templates\n- Ship v0.1.8");
    expect(parsed.title).toBe("Launch Plan");
    expect(parsed.bullets).toEqual(["Build core engine", "Add templates", "Ship v0.1.8"]);

    const outlineScene = sceneFromOutline(parsed.title, parsed.bullets, { width: 1920, startTime: 0 });
    expect(outlineScene.beats.length).toBe(5); // title + 3 bullets + summary
    expect(compileStage(outlineScene).tracks.length).toBe(outlineScene.elements.length);

    const root = { ...createDefaultWhiteboardNode("n-root", "mindmapTopic", 400, 300), text: "Briefcast Architecture" };
    const b1 = { ...createDefaultWhiteboardNode("n-1", "mindmapSubtopic", 700, 200), text: "Video Engine" };
    const b2 = { ...createDefaultWhiteboardNode("n-2", "mindmapSubtopic", 700, 420), text: "Docs & Whiteboard" };
    const sub = { ...createDefaultWhiteboardNode("n-1a", "mindmapSubtopic", 960, 200), text: "60fps WebGL" };
    const e1 = createDefaultWhiteboardEdge("e-1", { nodeId: root.id, anchor: "auto" }, { nodeId: b1.id, anchor: "auto" });
    const e2 = createDefaultWhiteboardEdge("e-2", { nodeId: root.id, anchor: "auto" }, { nodeId: b2.id, anchor: "auto" });
    const e3 = createDefaultWhiteboardEdge("e-3", { nodeId: b1.id, anchor: "auto" }, { nodeId: sub.id, anchor: "auto" });
    const wb: WhiteboardDocument = {
      version: WHITEBOARD_SCHEMA_VERSION,
      id: "wb-1",
      name: "Architecture Map",
      showGrid: true,
      snapToGrid: true,
      createdAt: "",
      updatedAt: "",
      activePageId: "p1",
      pages: [{ id: "p1", name: "Page 1", nodes: [root, b1, b2, sub], edges: [e1, e2, e3] }],
    };
    const mmScene = sceneFromWhiteboardMindmap(wb, { width: 1920, startTime: 1 });
    expect(mmScene.beats.length).toBe(4); // root + 2 branches + overview
    // 1:1 faithful Whiteboard bridge preserves all 3 connectors (root->b1, root->b2, b1->sub).
    expect(mmScene.elements.filter((el) => el.kind === "connector").length).toBe(3);
    expect(compileStage(mmScene).duration).toBeGreaterThan(6);
  });

  it("evenly distributes elements and fits an element cleanly to stage", () => {
    let sc = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    const a = makeShapeElement({ x: 100, y: 400, width: 100, height: 100 });
    const b = makeShapeElement({ x: 250, y: 400, width: 100, height: 100 });
    const c = makeShapeElement({ x: 900, y: 400, width: 100, height: 100 });
    sc = addElement(addElement(addElement(sc, 0, a), 0, b), 0, c);
    sc = distributeElements(sc, 0, "x");
    // Span from 100 to 1000 (900px) with 3 boxes of 100px => gap = 300px => middle box at x = 500
    expect(elementInBeat(sc, 0, b.id)?.x).toBe(500);

    sc = fitElementToStage(sc, 0, a.id, 90);
    const fitted = elementInBeat(sc, 0, a.id)!;
    expect(fitted.height).toBe(900);
    expect(fitted.width).toBe(900);
    expect(fitted.y).toBe(90);
    expect(fitted.x).toBe(Math.round((1920 - 900) / 2));
  });

  it("duplicates and reorders beats while preserving every beat's exact resolved visual and camera state", () => {
    let sc = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    const box = makeShapeElement({ x: 200, y: 300, width: 300, height: 180, color: "#2563eb" });
    sc = addElement(sc, 0, box);
    sc = addBeat(sc, 0, 1.5).scene;
    sc = setElementProps(sc, 1, box.id, { x: 900, color: "#10b981" });
    sc = setBeatCamera(sc, 1, { zoom: 1.4, panX: 120 });
    sc = addBeat(sc, 1, 2.5).scene;
    sc = setElementProps(sc, 2, box.id, { visible: false });

    // Duplicate beat 1: new beat 2 matches beat 1's hold, color, position & camera, while old beat 2 (now beat 3) stays hidden.
    const dup = duplicateBeat(sc, 1);
    expect(dup.index).toBe(2);
    expect(dup.scene.beats.length).toBe(4);
    expect(dup.scene.beats[2].hold).toBe(1.5);
    expect(elementInBeat(dup.scene, 2, box.id)?.x).toBe(900);
    expect(elementInBeat(dup.scene, 2, box.id)?.color).toBe("#10b981");
    expect(resolvedBeatCamera(dup.scene, 2).zoom).toBeCloseTo(1.4, 3);
    expect(elementInBeat(dup.scene, 3, box.id)?.visible).toBe(false);

    // Reorder beat 1 -> beat 0 on original 3-beat scene: beat 0 should now have x=900, green, zoom=1.4; beat 1 has x=200, blue, zoom=1.
    const moved = reorderBeat(sc, 1, 0);
    expect(moved.index).toBe(0);
    expect(elementInBeat(moved.scene, 0, box.id)?.x).toBe(900);
    expect(elementInBeat(moved.scene, 0, box.id)?.color).toBe("#10b981");
    expect(resolvedBeatCamera(moved.scene, 0).zoom).toBeCloseTo(1.4, 3);
    expect(elementInBeat(moved.scene, 1, box.id)?.x).toBe(200);
    expect(elementInBeat(moved.scene, 1, box.id)?.color).toBe("#2563eb");
    expect(resolvedBeatCamera(moved.scene, 1).zoom).toBeCloseTo(1, 3);
    expect(elementInBeat(moved.scene, 2, box.id)?.visible).toBe(false);
    expect(compileStage(moved.scene).duration).toBeCloseTo(sceneDuration(sc), 4);
  });

  it("refits a 16:9 scene cleanly to 9:16 and 1:1 while keeping all on-stage elements inside safe bounds", () => {
    let sc = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    const card = makeShapeElement({ x: 1200, y: 260, width: 600, height: 320, color: "#ffffff", radius: 24 });
    sc = addElement(sc, 0, card);
    sc = setBeatCamera(sc, 0, { zoom: 1.2, panX: 300 });

    const vertical = refitSceneToWidth(sc, 607.5);
    expect(vertical.width).toBeCloseTo(607.5, 2);
    const vCard = elementInBeat(vertical, 0, card.id)!;
    expect(vCard.x).toBeGreaterThanOrEqual(0);
    expect(vCard.x + vCard.width).toBeLessThanOrEqual(607.5);
    expect(resolvedBeatCamera(vertical, 0).panX).toBeLessThan(150);
    expect(compileStage(vertical).tracks.length).toBe(vertical.elements.length);

    const square = refitSceneToWidth(sc, 1080);
    expect(square.width).toBe(1080);
    const sCard = elementInBeat(square, 0, card.id)!;
    expect(sCard.x).toBeGreaterThanOrEqual(0);
    expect(sCard.x + sCard.width).toBeLessThanOrEqual(1080);
  });

  it("persists user scene templates with live thumbnails and notifies reactive subscribers", () => {
    const sc = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    let hits = 0;
    const unsub = subscribeUserSceneTemplates(() => {
      hits += 1;
    });
    const fakeThumb = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
    const saved = saveUserSceneTemplate("Branded Promo", sc, fakeThumb);
    expect(saved[0].thumbnail).toBe(fakeThumb);
    expect(hits).toBeGreaterThanOrEqual(1);

    const verticalTarget = makeStageScene({ startTime: 4, frameWidth: 1080, frameHeight: 1920 });
    const applied = applyUserSceneTemplate(verticalTarget, saved[0]);
    expect(applied.width).toBeCloseTo(607.5, 2);
    expect(applied.startTime).toBe(4);

    deleteUserSceneTemplate(saved[0].id);
    expect(loadUserSceneTemplates().length).toBe(0);
    unsub();
  });

  it("animates Bezier path trimStart/trimEnd, per-beat backdrops, per-element delay, and custom easing", () => {
    let sc = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    const pathEl = makePathElement(1920, { color: "#2563eb", thickness: 22 });
    pathEl.props.trimEnd = 0;
    pathEl.easing = "expoOut";
    pathEl.easeDuration = 0.8;
    pathEl.delay = 0.25;
    sc = addElement(sc, 0, pathEl);
    sc = addBeat(sc, 0, 2).scene;
    sc = setElementProps(sc, 1, pathEl.id, { trimEnd: 1 });
    sc = setBeatBackground(sc, 1, { kind: "color", color: "#06080c", pattern: "scanlines", patternDrift: 16 });

    expect(resolvedBeatBackground(sc, 0).kind).toBe("color");
    expect(isLightStageBackground(resolvedBeatBackground(sc, 0))).toBe(true);
    expect(isLightStageBackground(resolvedBeatBackground(sc, 1))).toBe(false);

    const compiled = compileStage(sc);
    const midBg = sampleStageBackground(compiled, 3.10);
    expect(midBg.moving).toBe(true);
    const beforeDelay = sampleStage(compiled, 3.10).find((e) => e.id === pathEl.id)!;
    expect(beforeDelay.trimEnd).toBeCloseTo(0, 3);
    const midEase = sampleStage(compiled, 3.65).find((e) => e.id === pathEl.id)!;
    expect(midEase.trimEnd ?? 0).toBeGreaterThan(0.8);
    expect(midEase.trimEnd ?? 0).toBeLessThan(1.0);
    const settled = sampleStage(compiled, 4.2).find((e) => e.id === pathEl.id)!;
    expect(settled.trimEnd).toBeCloseTo(1, 3);
  });

  it("non-destructively replaces images, shapes, and device screens while preserving all beats and FX", () => {
    let sc = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    const card = makeShapeElement({ x: 300, y: 200, width: 640, height: 400, color: "#ff5a36", radius: 28 });
    card.sheen = { enabled: true, speed: 0.4, opacity: 0.25 };
    card.fx = { shockwave: true, shockwaveColor: "#38bdf8" };
    card.blendMode = "screen";
    card.delay = 0.15;
    card.easing = "cubic";
    card.loops = [{ kind: "float", amount: 12, period: 3 }];
    sc = addElement(sc, 0, card);
    sc = addBeat(sc, 0, 2).scene;
    sc = setElementProps(sc, 1, card.id, { x: 880, rotateY: 18, scale: 1.1 });

    const swappedForm = replaceElementShapeForm(sc, card.id, 1, "star", { sides: 5, inner: 0.45 });
    expect(elementInBeat(swappedForm, 1, card.id)?.form).toBe("star");
    expect(elementInBeat(swappedForm, 1, card.id)?.x).toBe(880);
    expect(swappedForm.elements.find((e) => e.id === card.id)?.sheen?.enabled).toBe(true);

    const asImg = replaceElementWithImage(sc, card.id, 0, "C:/shots/studio.png");
    const imgEl = asImg.elements.find((e) => e.id === card.id)!;
    expect(imgEl.kind).toBe("image");
    expect(imgEl.image?.src).toBe("C:/shots/studio.png");
    expect(imgEl.sheen?.enabled).toBe(true);
    expect(imgEl.fx?.shockwave).toBe(true);
    expect(imgEl.blendMode).toBe("screen");
    expect(imgEl.delay).toBe(0.15);
    expect(imgEl.loops?.length).toBe(1);
    expect(elementInBeat(asImg, 1, card.id)?.x).toBe(880);
    expect(elementInBeat(asImg, 1, card.id)?.rotateY).toBe(18);

    const asDev = wrapElementInDevice(asImg, card.id, "studio");
    const devBeatSwap = replaceElementWithImage(asDev, card.id, 1, "C:/shots/motion.png", { beatOnly: true });
    const devEl = devBeatSwap.elements.find((e) => e.id === card.id)!;
    expect(devEl.kind).toBe("device");
    expect(devEl.device?.style).toBe("studio");
    expect(devEl.device?.screenSrc).toBe("C:/shots/studio.png");
    expect(elementInBeat(devBeatSwap, 1, card.id)?.screenSrc).toBe("C:/shots/motion.png");
    expect(elementInBeat(devBeatSwap, 1, card.id)?.x).toBe(880);
    expect(devEl.fx?.shockwave).toBe(true);

    const standaloneDev = makeDeviceElement(1920, { style: "macbook", screenSrc: "C:/shots/a.png" });
    const devScene = addElement(sc, 0, standaloneDev);
    expect(compileStage(devScene).tracks.length).toBe(devScene.elements.length);
  });

  it("builds and compiles all 6 Kinetic Launch acts cleanly without scanline bleed on light beats", () => {
    expect(KINETIC_LAUNCH_TEMPLATES.length).toBe(6);
    let totalDur = 0;
    for (const tpl of KINETIC_LAUNCH_TEMPLATES) {
      const sc16 = tpl.build({ width: 1920, startTime: totalDur });
      const c16 = compileStage(sc16);
      expect(c16.tracks.length).toBe(sc16.elements.length);
      expect(c16.duration).toBeGreaterThan(2);
      totalDur += c16.duration;

      // Also compiles cleanly for 9:16 vertical
      const sc9 = tpl.build({ width: 607.5, startTime: 0 });
      expect(compileStage(sc9).tracks.length).toBe(sc9.elements.length);
    }
    expect(totalDur).toBeGreaterThan(19);

    // Act 3 ("So, progress slows" -> Dark CRT hard cut): Beat 1 must be pure clean white (no scanlines!),
    // Beat 2 hard-cuts cleanly to dark CRT scanlines with zero gray-stripe bleed.
    const act3 = KINETIC_LAUNCH_TEMPLATES[2].build({ width: 1920, startTime: 0 });
    const c3 = compileStage(act3);
    const beat1Bg = sampleStageBackground(c3, 0.8).background;
    expect(isLightStageBackground(beat1Bg)).toBe(true);
    expect(beat1Bg.kind !== "none" ? beat1Bg.pattern : undefined).toBeUndefined();

    const beat2Bg = sampleStageBackground(c3, 1.4).background;
    expect(isLightStageBackground(beat2Bg)).toBe(false);
    expect(beat2Bg.kind !== "none" ? beat2Bg.pattern : undefined).toBe("scanlines");
  });

  it("computes instantaneous velocity (vx, vy) for directional GPU motion blur across spring and custom easing", () => {
    let sc = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    sc.motionBlur = 0.55;
    const springCard = makeShapeElement({ x: 100, y: 300, width: 240, height: 140, color: "#2563eb" });
    const easedCard = {
      ...makeShapeElement({ x: 100, y: 540, width: 240, height: 140, color: "#10b981" }),
      easing: "expoOut" as const,
      easeDuration: 0.5,
    };
    sc = addElement(sc, 0, springCard);
    sc = addElement(sc, 0, easedCard);
    sc = addBeat(sc, 0, 2.0).scene;
    sc = setElementProps(sc, 1, springCard.id, { x: 1200, y: 300 });
    sc = setElementProps(sc, 1, easedCard.id, { x: 1200, y: 540 });

    const c = compileStage(sc);
    const beat1Start = c.beatStarts[1];
    // Right after beat 1 starts, both elements are accelerating strongly rightward (vx > 200 stage units/sec)
    const mid = sampleStage(c, beat1Start + 0.12);
    const sSpring = mid.find((e) => e.id === springCard.id)!;
    const sEased = mid.find((e) => e.id === easedCard.id)!;
    expect(sSpring.vx).toBeGreaterThan(200);
    expect(Math.abs(sSpring.vy)).toBeLessThan(1);
    expect(sEased.vx).toBeGreaterThan(200);

    // Once settled at the end of beat 1, velocity returns cleanly to 0
    const settled = sampleStage(c, beat1Start + 1.9);
    expect(settled.find((e) => e.id === springCard.id)!.vx).toBe(0);
    expect(settled.find((e) => e.id === easedCard.id)!.vx).toBe(0);
  });

  it("samples Cinetic GPU beat transitions, shallow DoF rack focus pulls, and light spill contact FX", () => {
    let sc = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    const hero = {
      ...makeShapeElement({ x: 400, y: 300, width: 320, height: 200, color: "#3b82f6" }),
      fx: { lightSpill: { enabled: true, color: "#38bdf8", radius: 160, intensity: 0.7 } },
    };
    sc = addElement(sc, 0, hero);
    sc = addBeat(sc, 0, 1.5).scene;
    sc.beats[1] = {
      ...sc.beats[1],
      transition: { kind: "seam", duration: 0.4, axis: "x" },
      rackFocus: { targetId: hero.id, blur: 12 },
    };

    const c = compileStage(sc);
    const b1 = c.beatStarts[1];

    // Before beat 1: no transition, no rack focus
    expect(sampleStageTransition(c, b1 - 0.1)).toBeNull();
    expect(sampleStageRackFocus(c, b1 - 0.1).blur).toBe(0);

    // Mid beat 1 transition (50% through 0.4s seam split)
    const tr = sampleStageTransition(c, b1 + 0.2)!;
    expect(tr).not.toBeNull();
    expect(tr.spec.kind).toBe("seam");
    expect(tr.progress).toBeCloseTo(0.5, 3);
    expect(tr.prevTime).toBeLessThan(b1);
    expect(stageIsMoving(c, b1 + 0.2)).toBe(true);

    // Rack focus pulls smoothly mid-pull, then settles at full blur on hero
    const rfMid = sampleStageRackFocus(c, b1 + 0.16);
    expect(rfMid.targetId).toBe(hero.id);
    expect(rfMid.blur).toBeGreaterThan(2);
    expect(rfMid.blur).toBeLessThan(12);
    expect(rfMid.moving).toBe(true);

    const rfSettled = sampleStageRackFocus(c, b1 + 0.6);
    expect(rfSettled.blur).toBeCloseTo(12, 3);
    expect(rfSettled.moving).toBe(false);

    // After transition ends, sampleStageTransition returns null
    expect(sampleStageTransition(c, b1 + 0.5)).toBeNull();

    // Light spill keeps hero moving during its 0..0.48s contact bloom
    const atContact = sampleStage(c, 0.15).find((e) => e.id === hero.id)!;
    expect(atContact.moving).toBe(true);
  });

  it("reflows inline sentences seamlessly from the center seam, locks shared prefixes, and animates split-color type", () => {
    const fixedMeasure: StageMeasure = {
      text: (_el, text) => ({
        width: Math.max(20, text.length * 24),
        height: 60,
        glyphs: [],
      }),
    };

    // 1. Inline Sentence ("Edit videos" [Inline Slot Pill] "at 60fps")
    let sc = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    const inlineRes = addInlineSentenceToScene(sc, 0, {
      leftText: "Edit videos",
      slotLabel: "100% Local",
      rightText: "at 60fps",
    });
    sc = inlineRes.scene;
    expect(sc.beats.length).toBe(2);

    const c = compileStage(sc, fixedMeasure);
    const leftId = sc.elements.find((e) => e.name === "Sentence · Left")!.id;
    const rightId = sc.elements.find((e) => e.name === "Sentence · Right")!.id;
    const slotId = inlineRes.slotId;

    // Beat 0 (settled): slot is hidden, Left & Right sit snugly centered side-by-side
    const atB0 = sampleStage(c, 1.5);
    const leftB0 = atB0.find((e) => e.id === leftId)!;
    const rightB0 = atB0.find((e) => e.id === rightId)!;
    expect(atB0.find((e) => e.id === slotId)).toBeUndefined();

    // Beat 1 (settled): slot opens right between Left & Right -> Left moves further left, Right moves further right on exact same baseline!
    const atB1 = sampleStage(c, c.beatStarts[1] + 1.5);
    const leftB1 = atB1.find((e) => e.id === leftId)!;
    const rightB1 = atB1.find((e) => e.id === rightId)!;
    const slotB1 = atB1.find((e) => e.id === slotId)!;
    expect(leftB1.x).toBeLessThan(leftB0.x);
    expect(rightB1.x).toBeGreaterThan(rightB0.x);
    expect(leftB1.y).toBeCloseTo(leftB0.y, 1);
    expect(rightB1.y).toBeCloseTo(rightB0.y, 1);
    expect(slotB1.x).toBeGreaterThan(leftB1.x);
    expect(slotB1.x).toBeLessThan(rightB1.x);

    // 2. Shared-stem / punctuation-aware glyph IDs ("Studio" -> "Studio." and "Edit" -> "Editing")
    const assigned = assignGlyphIds(["One Local Studio", "One Local Studio."]);
    // Every letter of "Studio" keeps its exact glyph ID while only "." gets a fresh ID
    const studioPrevIds = assigned.ids[0].slice(10, 16);
    const studioNextIds = assigned.ids[1].slice(10, 16);
    expect(studioNextIds).toEqual(studioPrevIds);
    expect(assigned.ids[1][16]).not.toBeNull();

    // 3. lockPrefix keeps x anchored when centered text changes length
    const lockedText = {
      ...sc.elements.find((e) => e.id === leftId)!,
      parent: undefined,
      textLook: { fontSize: 64, textAlign: "center" as const, lockPrefix: true },
      props: { ...sc.elements.find((e) => e.id === leftId)!.props, x: 400, width: 600, text: "One Local App" },
    };
    const b0Laid = layoutBeat([lockedText], [lockedText.props], fixedMeasure, new Map());
    const b1Laid = layoutBeat([lockedText], [{ ...lockedText.props, text: "One Local Studio Pro" }], fixedMeasure, new Map());
    expect(b0Laid[0].x).toBe(400);
    expect(b1Laid[0].x).toBe(400);

    // 4. Split-color headline animates split channel smoothly from 0 -> 1 across beat boundary
    const splitRes = addSplitInvertHeadlineToScene(makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 }), 0);
    const cs = compileStage(splitRes.scene, fixedMeasure);
    const sStart = sampleStage(cs, 0.5).find((e) => e.id === splitRes.elementId)!;
    const sMid = sampleStage(cs, cs.beatStarts[1] + 0.18).find((e) => e.id === splitRes.elementId)!;
    const sEnd = sampleStage(cs, cs.beatStarts[1] + 1.5).find((e) => e.id === splitRes.elementId)!;
    expect(sStart.split).toBeCloseTo(0, 3);
    expect(sMid.split!).toBeGreaterThan(0.2);
    expect(sMid.split!).toBeLessThan(0.95);
    expect(sEnd.split).toBeCloseTo(1, 3);
  });

  it("links cross-scene Match-Cut handoffs at exact screen coordinates and builds Passing-Images Kinetic Bursts", () => {
    // 1. Cross-scene Match-Cut handoff
    let sceneA = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    const card = makeShapeElement({ x: 180, y: 240, width: 360, height: 220, color: "#2563eb", radius: 20 });
    card.name = "Feature Card";
    sceneA = addElement(sceneA, 0, card);
    const sceneB = makeStageScene({ startTime: 3, frameWidth: 1920, frameHeight: 1080 });

    const linked = createMatchCutLink(sceneA, card.id, sceneB);
    expect(linked.matchCutId).toBeTruthy();
    expect(linked.prevScene.elements.find((e) => e.id === card.id)?.matchCutId).toBe(linked.matchCutId);

    const nextEl = linked.nextScene.elements.find((e) => e.id === linked.linkedElementId)!;
    expect(nextEl.matchCutId).toBe(linked.matchCutId);
    // Enter delta carries opacity=1, blur=0 and exact offset back to sceneA's final center
    expect(nextEl.enter?.opacity).toBe(1);
    expect(nextEl.enter?.blur).toBe(0);
    expect(nextEl.enter?.dx).toBeLessThan(-200);

    // At t=0 of sceneB, the match-cut element starts right at sceneA's resting center (zero visual jump!)
    const compiledB = compileStage(applyMatchCutHandoff(linked.prevScene, linked.nextScene));
    const atCut = sampleStage(compiledB, 0.001).find((e) => e.id === linked.linkedElementId)!;
    const prevCx = card.props.x + card.props.width / 2;
    const cutCx = atCut.x + atCut.width / 2;
    expect(Math.abs(cutCx - prevCx)).toBeLessThan(8);

    // 2. Passing-Images Kinetic Burst enables directional motionBlur and interrupts with a centered hero device
    const burstBase = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    const burst = addPassingBurstToScene(burstBase, 0, {
      headline: "One Local Studio",
      imagePaths: ["a.png", "b.png", "c.png", "d.png", "hero.png"],
    });
    expect(burst.scene.motionBlur).toBeGreaterThanOrEqual(0.5);
    expect(burst.scene.beats.length).toBe(2);
    const heroEl = burst.scene.elements.find((e) => e.id === burst.heroId)!;
    expect(heroEl.kind).toBe("device");
    expect(heroEl.fx?.lightSpill?.enabled).toBe(true);
    expect(compileStage(burst.scene).tracks.length).toBe(burst.scene.elements.length);
  });

  it("draws hidden path ribbons on from 0 -> 100%, wipes them off on exit, and flags Fast Snake ribbons as continuously moving", () => {
    let sc = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    const ribbon = makePathElement(1920, { color: "#2563eb", thickness: 20 });
    ribbon.props.visible = false;
    ribbon.easing = "expoOut";
    ribbon.easeDuration = 0.6;
    sc = addElement(sc, 0, ribbon);
    sc = addBeat(sc, 0, 1.5).scene;
    sc = setElementProps(sc, 1, ribbon.id, { visible: true, trimStart: 0, trimEnd: 1 });
    sc = addBeat(sc, 1, 1.5).scene;
    sc = setElementProps(sc, 2, ribbon.id, { visible: false });

    const compiled = compileStage(sc);
    const b1 = compiled.beatStarts[1];
    const b2 = compiled.beatStarts[2];

    // Hidden in beat 0
    expect(sampleStage(compiled, 0.5).find((e) => e.id === ribbon.id)).toBeUndefined();

    // Right at beat 1 arrival: full opacity, drawing on smoothly from trimEnd=0 (NOT popping in at trimEnd=1!)
    const atArrival = sampleStage(compiled, b1 + 0.001).find((e) => e.id === ribbon.id)!;
    expect(atArrival).toBeDefined();
    expect(atArrival.opacity).toBeCloseTo(1, 2);
    expect(atArrival.trimEnd ?? 1).toBeLessThan(0.1);

    // Mid draw-on: partially drawn
    const midDraw = sampleStage(compiled, b1 + 0.15).find((e) => e.id === ribbon.id)!;
    expect(midDraw.trimEnd ?? 0).toBeGreaterThan(0.15);
    expect(midDraw.trimEnd ?? 1).toBeLessThan(0.95);

    // Settled in beat 1: fully drawn
    const settled = sampleStage(compiled, b1 + 1.1).find((e) => e.id === ribbon.id)!;
    expect(settled.trimEnd).toBeCloseTo(1, 3);
    expect(settled.trimStart ?? 0).toBeCloseTo(0, 3);

    // Mid exit in beat 2: wipes off tail-first (trimStart advancing toward 1)
    const midExit = sampleStage(compiled, b2 + 0.15).find((e) => e.id === ribbon.id)!;
    expect(midExit).toBeDefined();
    expect(midExit.trimStart ?? 0).toBeGreaterThan(0.15);

    // Settled exit in beat 2: completely gone
    expect(sampleStage(compiled, b2 + 1.1).find((e) => e.id === ribbon.id)).toBeUndefined();

    // Fast Snake mode: hidden in beat 0, continuously moving when visible in beat 1
    const snakeScene: typeof sc = {
      ...sc,
      elements: sc.elements.map((el) =>
        el.id === ribbon.id
          ? { ...el, path: { ...el.path!, snake: { enabled: true, speed: 1.4, length: 0.45, wave: 16 } } }
          : el
      ),
    };
    const snakeCompiled = compileStage(snakeScene);
    expect(sampleStage(snakeCompiled, 0.5).find((e) => e.id === ribbon.id)).toBeUndefined();
    const snakeSettled = sampleStage(snakeCompiled, b1 + 1.2).find((e) => e.id === ribbon.id)!;
    expect(snakeSettled.moving).toBe(true);
    expect(stageIsMoving(snakeCompiled, b1 + 1.2)).toBe(true);

    // Also verify Kinetic 2 Solid Blue Ribbon uses PATH_ENTER draw-on
    const act2 = KINETIC_LAUNCH_TEMPLATES[1].build({ width: 1920, startTime: 0 });
    const blueRibbon = act2.elements.find((e) => e.name === "Solid Blue Ribbon")!;
    expect(blueRibbon.enter?.trimEnd).toBe(0);
    expect(blueRibbon.exit?.trimStart).toBe(1);
  });

  it("tracks GPU animated shape borders (Beam, Trace, Spin, Pulse) accurately across visible and hidden beats", () => {
    const baseScene = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    const makeBordered = (anim: NonNullable<NonNullable<StageElement["shape"]>["stroke"]>["anim"]) => {
      let sc = addBeat(baseScene, 0, 2.0).scene;
      const box = makeShapeElement({ x: 500, y: 360, width: 520, height: 140, color: "#2563eb", radius: 20 });
      box.props.visible = false;
      box.shape = {
        ...box.shape,
        stroke: { color: "#38bdf8", width: 6, align: "outside", anim },
      };
      sc = addElement(sc, 0, box);
      sc = setElementProps(sc, 1, box.id, { visible: true });
      return { sc, boxId: box.id };
    };

    // Beam, Spin, and Pulse: hidden in beat 0 (not moving), continuously moving once visible in beat 1
    for (const kind of ["beam", "spin", "pulse"] as const) {
      const { sc, boxId } = makeBordered({ kind, speed: 1.0, length: 0.35, color2: "#ffffff" });
      const c = compileStage(sc);
      const b1 = c.beatStarts[1];
      expect(sampleStage(c, 0.5).find((e) => e.id === boxId)).toBeUndefined();
      const sVisible = sampleStage(c, b1 + 1.4).find((e) => e.id === boxId)!;
      expect(sVisible.moving).toBe(true);
      expect(stageIsMoving(c, b1 + 1.4)).toBe(true);
    }

    // Trace: moves during draw duration (1 / speed = 0.5s at speed=2.0), then settles cleanly to moving=false
    const { sc: traceSc, boxId: traceId } = makeBordered({ kind: "trace", speed: 2.0, color2: "#ffffff" });
    const cTrace = compileStage(traceSc);
    const b1 = cTrace.beatStarts[1];
    expect(sampleStage(cTrace, b1 + 0.2).find((e) => e.id === traceId)!.moving).toBe(true);
    expect(sampleStage(cTrace, b1 + 1.6).find((e) => e.id === traceId)!.moving).toBe(false);
  });

  it("supports typing text directly inside any shape with auto-contrast ink and pre-warmed text states", () => {
    expect(autoShapeTextColor("#2563eb")).toBe("#ffffff");
    expect(autoShapeTextColor("#f8fafc")).toBe("#0f172a");
    expect(autoShapeTextColor("rgba(0,0,0,0)")).toBe("#0f172a");

    let sc = makeStageScene({ startTime: 0, frameWidth: 1920, frameHeight: 1080 });
    const pill = makeShapeElement({ x: 520, y: 420, width: 480, height: 110, color: "#2563eb", radius: 55 });
    pill.textLook = defaultShapeTextLook({ width: 480, height: 110, color: "#2563eb" });
    pill.props.text = "Get Started";
    sc = addElement(sc, 0, pill);
    sc = addBeat(sc, 0, 1.5).scene;
    sc = setElementProps(sc, 1, pill.id, { text: "Download Free" });

    const compiled = compileStage(sc);
    const states = stageTextStates(compiled).get(pill.id);
    expect(states?.map((s) => s.text)).toEqual(["Get Started", "Download Free"]);
    expect(states?.[0].color).toBe("#ffffff");
    expect(sampleStage(compiled, 0.5).find((e) => e.id === pill.id)?.text).toBe("Get Started");
    expect(sampleStage(compiled, compiled.beatStarts[1] + 0.5).find((e) => e.id === pill.id)?.text).toBe("Download Free");
  });
});
