import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { importPptxSlides } from "./whiteboardSlidesImport";
import {
  buildNodeAnimationKeyframes,
  buildSlideTransitionKeyframes,
  computeNodePresentationState,
  getSlideMaxBuildStep,
  scheduleSlideStepAnimations,
} from "./whiteboardPresentationAnimations";
import { nodeDropShadowCSS } from "./whiteboardHandlers";

async function buildComplexAnimatedPptx(): Promise<Uint8Array> {
  const zip = new JSZip();

  zip.file(
    "ppt/presentation.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
                    xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst>
      <p:sldSz cx="12192000" cy="6858000"/>
    </p:presentation>`
  );

  zip.file(
    "ppt/_rels/presentation.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/>
    </Relationships>`
  );

  zip.file(
    "ppt/slides/slide1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
    <p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"
           xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
           xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"
           xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">
      <p:cSld>
        <p:spTree>
          <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
          <p:grpSpPr/>

          <!-- Shape 2: Hero Card with outerShdw, glow, softEdge, reflection, 3D bevel, radial gradient -->
          <p:sp>
            <p:nvSpPr><p:cNvPr id="2" name="Hero Card"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
            <p:spPr>
              <a:xfrm><a:off x="914400" y="914400"/><a:ext cx="3657600" cy="1828800"/></a:xfrm>
              <a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom>
              <a:gradFill>
                <a:gsLst>
                  <a:gs pos="0"><a:srgbClr val="2563EB"/></a:gs>
                  <a:gs pos="100000"><a:srgbClr val="7C3AED"/></a:gs>
                </a:gsLst>
                <a:path path="circle"/>
              </a:gradFill>
              <a:effectLst>
                <a:outerShdw blurRad="127000" dist="63500" dir="5400000">
                  <a:srgbClr val="0F172A"><a:alpha val="45000"/></a:srgbClr>
                </a:outerShdw>
                <a:glow rad="101600">
                  <a:srgbClr val="38BDF8"><a:alpha val="70000"/></a:srgbClr>
                </a:glow>
                <a:softEdge rad="25400"/>
                <a:reflection blurRad="6350"/>
              </a:effectLst>
              <a:sp3d><a:bevelT w="63500" h="25400"/></a:sp3d>
            </p:spPr>
            <p:txBody><a:bodyPr/><a:p><a:r><a:t>Animated Hero</a:t></a:r></a:p></p:txBody>
          </p:sp>

          <!-- Group 10 containing shapes 11 and 12 -->
          <p:grpSp>
            <p:nvGrpSpPr><p:cNvPr id="10" name="Grouped Callout"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
            <p:grpSpPr>
              <a:xfrm>
                <a:off x="5000000" y="914400"/><a:ext cx="2400000" cy="1200000"/>
                <a:chOff x="0" y="0"/><a:chExt cx="2400000" cy="1200000"/>
              </a:xfrm>
            </p:grpSpPr>
            <p:sp>
              <p:nvSpPr><p:cNvPr id="11" name="Child A"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
              <p:spPr>
                <a:xfrm><a:off x="0" y="0"/><a:ext cx="1100000" cy="1000000"/></a:xfrm>
                <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
                <a:solidFill><a:srgbClr val="10B981"/></a:solidFill>
              </p:spPr>
              <p:txBody><a:bodyPr/><a:p><a:r><a:t>Group Child A</a:t></a:r></a:p></p:txBody>
            </p:sp>
            <p:sp>
              <p:nvSpPr><p:cNvPr id="12" name="Child B"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
              <p:spPr>
                <a:xfrm><a:off x="1200000" y="0"/><a:ext cx="1100000" cy="1000000"/></a:xfrm>
                <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
                <a:solidFill><a:srgbClr val="F59E0B"/></a:solidFill>
              </p:spPr>
              <p:txBody><a:bodyPr/><a:p><a:r><a:t>Group Child B</a:t></a:r></a:p></p:txBody>
            </p:sp>
          </p:grpSp>
        </p:spTree>
      </p:cSld>

      <!-- Modern PowerPoint 2010+ Slide Transition wrapped in AlternateContent -->
      <mc:AlternateContent>
        <mc:Choice Requires="p14">
          <p:transition spd="med" p14:dur="750" advTm="4500">
            <p14:cube dir="l"/>
          </p:transition>
        </mc:Choice>
        <mc:Fallback>
          <p:transition spd="med"><p:fade/></p:transition>
        </mc:Fallback>
      </mc:AlternateContent>

      <!-- Complex PowerPoint Timing Tree: Click 1 Fly-In + WithPrev Spin + AfterPrev MotionPath; Click 2 Group Exit -->
      <p:timing>
        <p:tnLst>
          <p:par>
            <p:cTn id="1" dur="indefinite" nodeType="tmRoot">
              <p:childTnLst>
                <p:seq concurrent="1" nextAc="seek">
                  <p:cTn id="2" dur="indefinite" nodeType="mainSeq">
                    <p:childTnLst>
                      <!-- Click 1 -->
                      <p:par>
                        <p:cTn id="3" fill="hold">
                          <p:childTnLst>
                            <p:par>
                              <p:cTn id="4" presetID="2" presetClass="entr" presetSubtype="4" nodeType="clickEffect" dur="600" decel="50000">
                                <p:stCondLst><p:cond delay="0"/></p:stCondLst>
                                <p:childTnLst>
                                  <p:set><p:cBhvr><p:cTn id="5" dur="1"/><p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cBhvr><p:to><p:strVal val="visible"/></p:to></p:set>
                                </p:childTnLst>
                              </p:cTn>
                            </p:par>
                            <p:par>
                              <p:cTn id="6" presetID="8" presetClass="emph" nodeType="withEffect" repeatCount="indefinite">
                                <p:childTnLst>
                                  <p:animRot by="21600000">
                                    <p:cBhvr><p:cTn id="7" dur="2000"/><p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cBhvr>
                                  </p:animRot>
                                </p:childTnLst>
                              </p:cTn>
                            </p:par>
                            <p:par>
                              <p:cTn id="8" presetID="0" presetClass="path" nodeType="afterEffect">
                                <p:stCondLst><p:cond delay="100"/></p:stCondLst>
                                <p:childTnLst>
                                  <p:animMotion path="M 0 0 L 0.25 0.1 C 0.3 0.2 0.4 0.2 0.5 0 E">
                                    <p:cBhvr><p:cTn id="9" dur="1000"/><p:tgtEl><p:spTgt spid="2"/></p:tgtEl></p:cBhvr>
                                  </p:animMotion>
                                </p:childTnLst>
                              </p:cTn>
                            </p:par>
                          </p:childTnLst>
                        </p:cTn>
                      </p:par>
                      <!-- Click 2: Exit whole Group 10 -->
                      <p:par>
                        <p:cTn id="10" fill="hold">
                          <p:childTnLst>
                            <p:par>
                              <p:cTn id="11" presetID="23" presetClass="exit" nodeType="clickEffect" dur="450">
                                <p:childTnLst>
                                  <p:set><p:cBhvr><p:cTn id="12" dur="1"/><p:tgtEl><p:spTgt spid="10"/></p:tgtEl></p:cBhvr><p:to><p:strVal val="hidden"/></p:to></p:set>
                                </p:childTnLst>
                              </p:cTn>
                            </p:par>
                          </p:childTnLst>
                        </p:cTn>
                      </p:par>
                    </p:childTnLst>
                  </p:cTn>
                </p:seq>
              </p:childTnLst>
            </p:cTn>
          </p:par>
        </p:tnLst>
      </p:timing>
    </p:sld>`
  );

  return zip.generateAsync({ type: "uint8array" });
}

describe("PPTX visual effects, transitions, and animation playback", () => {
  it("retains outer shadow, glow, softEdge, reflection, 3D bevel, radial gradient, slide transition, and complex animations from PPTX", async () => {
    const pptxBytes = await buildComplexAnimatedPptx();
    const deck = await importPptxSlides(pptxBytes);
    expect(deck.slides.length).toBe(1);

    const slide = deck.slides[0];
    const frame = slide.nodes.find((n) => n.shapeType === "artboard")!;
    expect(frame.slideTransition).toBeDefined();
    expect(frame.slideTransition?.type).toBe("cube");
    expect(frame.slideTransition?.direction).toBe("left");
    expect(frame.slideTransition?.durationMs).toBe(750);
    expect(frame.slideTransition?.advanceAfterMs).toBe(4500);

    // Verify all visual effects on Hero Card
    const hero = slide.nodes.find((n) => n.text.includes("Animated Hero"))!;
    expect(hero.fillType).toBe("radial");
    expect(hero.shadowEnabled).toBe(true);
    expect(hero.glowEnabled).toBe(true);
    expect(hero.glowColor).toBe("#38bdf8");
    expect(hero.softEdgeRadius).toBeGreaterThan(0);
    expect(hero.reflectionEnabled).toBe(true);
    expect(hero.bevelEnabled).toBe(true);
    const cssFilter = nodeDropShadowCSS(hero)!;
    expect(cssFilter).toContain("drop-shadow(");
    expect(cssFilter).toContain("blur(");

    // Verify 3 compound animations on Hero Card (Fly In + Infinite Spin + Cubic Bezier Motion Path)
    expect(hero.animations?.length).toBe(3);
    const [entr, spin, motion] = hero.animations!;
    expect(entr.category).toBe("entrance");
    expect(entr.effect).toBe("fly");
    expect(entr.direction).toBe("down");
    expect(entr.clickStep).toBe(1);
    expect(entr.durationMs).toBe(600);

    expect(spin.category).toBe("emphasis");
    expect(spin.effect).toBe("spin");
    expect(spin.trigger).toBe("withPrevious");
    expect(spin.clickStep).toBe(1);
    expect(spin.rotateByDeg).toBe(360);
    expect(spin.repeatCount).toBe("indefinite");

    expect(motion.category).toBe("motion");
    expect(motion.effect).toBe("motionPath");
    expect(motion.trigger).toBe("afterPrevious");
    expect(motion.clickStep).toBe(1);
    expect(motion.motionPath && motion.motionPath.length).toBeGreaterThan(10);
    // Final point (0.5 * 960 = 480px, 0 * 540 = 0px)
    const lastPt = motion.motionPath![motion.motionPath!.length - 1];
    expect(lastPt.dx).toBeCloseTo(480, 0);
    expect(lastPt.dy).toBeCloseTo(0, 0);

    // Verify Group 10 exit animation attached to BOTH Child A and Child B at clickStep 2
    const childA = slide.nodes.find((n) => n.text.includes("Group Child A"))!;
    const childB = slide.nodes.find((n) => n.text.includes("Group Child B"))!;
    expect(childA.animations?.[0].category).toBe("exit");
    expect(childA.animations?.[0].effect).toBe("zoom");
    expect(childA.animations?.[0].clickStep).toBe(2);
    expect(childB.animations?.[0].category).toBe("exit");
    expect(childB.animations?.[0].clickStep).toBe(2);

    // Verify Present Mode state machine & build steps
    expect(getSlideMaxBuildStep(slide.nodes)).toBe(2);

    // At step 0 (before first click): Hero starts hidden; Group children start visible
    expect(computeNodePresentationState(hero, 0).hidden).toBe(true);
    expect(computeNodePresentationState(childA, 0).hidden).toBe(false);

    // At step 1: Hero becomes visible & accumulates final motion-path offset (480px, 0px)
    const step1Sched = scheduleSlideStepAnimations(slide.nodes, 1);
    const heroStep1 = computeNodePresentationState(hero, 1, step1Sched.get(hero.id));
    expect(heroStep1.hidden).toBe(false);
    expect(heroStep1.persistentTransform).toContain("translate3d(480.0px, 0.0px, 0)");
    // AfterPrevious motion path waits until previous animations complete + 100ms delay
    const motionSched = heroStep1.stepAnimations.find((s) => s.anim.category === "motion")!;
    expect(motionSched.startOffsetMs).toBeGreaterThanOrEqual(700);

    // At step 2: Group children exit
    expect(computeNodePresentationState(childA, 2).hidden).toBe(true);
    expect(computeNodePresentationState(childB, 2).hidden).toBe(true);

    // Keyframe generation for motion path + cube slide transition
    const motionKf = buildNodeAnimationKeyframes(motion, 960, 540, motionSched.startOffsetMs);
    expect(motionKf.keyframes.length).toBeGreaterThan(10);
    expect(motionKf.options.delay).toBe(motionSched.startOffsetMs);

    const transKf = buildSlideTransitionKeyframes(frame.slideTransition!, 1)!;
    expect(transKf.durationMs).toBe(750);
    expect(transKf.keyframes.length).toBe(2);
  });
});
