// utils/stage/stageRenderer.ts
//
// Draws a compiled Stage scene (stageEngine.ts) at any moment, on the GPU (three.js). The same
// renderer paints the editor's preview and every frame of the export, so the two match pixel for
// pixel. An orthographic camera looks at the stage in stage units with y pointing down; one stage
// unit is outputHeight / 1080 device pixels.
//
// What each element becomes:
// - a shape, a text's box (pill, rounded, square) and the scene background: drawn by its signed
//   distance - a rounded rectangle, an ellipse, a ring or arc, a pie slice, or any outline from
//   stageShapes - an exact edge at any size, an outline inside, on or outside it, a pill that grows
//   without redrawing anything, blur that just widens the edge, and one form morphing into another
//   by blending the two distances;
// - text at rest: one raster of its lines (stageRaster.ts) placed on whole pixels - crisp. Text of
//   one colour is drawn white and tinted here, so a colour change (a line dimming) costs nothing;
// - a text mid-morph: its letters from a glyph atlas in ONE instanced draw - each letter's place,
//   atlas cell, colour, opacity and blur ride in per-instance attributes.
// Blur is a Gaussian (sigma as CSS blur()) sampled as a 32-tap disc from a pre-smoothed mip level.
//
// Nothing is created while a scene plays: prepare() lays out and draws every text state the scene
// reaches and builds every atlas first, so a beat starting is only new numbers. Only a text showing
// a live value (a clock) is redrawn as it plays, into one reused canvas.
//
// Colour is left alone end to end: textures and colours go in as the sRGB values they are and come
// out the same (raw shaders, no colour management) - the Stage matches the canvas exactly, and the
// whiteboard's own three.js scenes are untouched. Alpha is premultiplied throughout.
import * as THREE from "three";
import type { CompiledStage, SampledElement } from "./stageEngine";
import { sampleStage, sampleStageBackground, sampleStageCamera, sampleStageRackFocus, sampleStageTransition, stageGlyphSets, stageTextStates } from "./stageEngine";
import { isLightStageBackground } from "./stageEditing";
import { hasTemplate } from "./stageChannels";
import { parseStageColor } from "./stageColor";
import type { MeasuredText } from "./stageLayout";
import { FORM_INFO, FORM_KIND, MAX_VERTS, ShapeForm, formOutline, insetOutline } from "./stageShapes";
import { canvasStageMeasure, layoutLiveLine, liveCharset, stageFont } from "./stageMeasure";
import { GlyphAtlas, atlasCellKey, glyphAtlas, rasterStageText } from "./stageRaster";
import type { StageBlendMode, StageColorRun, StageElement, StageTextLook, StageWeightRun } from "./stageTypes";
import { DEFAULT_ENTER, DEFAULT_EXIT, STAGE_HEIGHT } from "./stageTypes";
import { StickerIcon, drawStickerIcon } from "../stickerIcons";
import { stageImage } from "./stageImages";
import { MATH_INK, MathMorphPlan, drawMath, drawMathMorph, mathLayout, planMathMorph } from "./stageMath";
import { GraphState, drawGraph } from "./stageGraph";
import { resolveStageConnectorGeometry } from "./stageConnectorGeom";

// A graph state's identity for redraw decisions (states are replaced, never mutated).
const graphIds = new WeakMap<GraphState, number>();
let nextGraphId = 1;
const graphId = (g: GraphState | undefined) => {
  if (!g) return 0;
  let id = graphIds.get(g);
  if (!id) graphIds.set(g, (id = nextGraphId++));
  return id;
};

const WIPE_KIND: Record<string, number> = { right: 0, left: 1, up: 2, down: 3, centre: 4 };

export interface StageOffset {
  dx: number;
  dy: number;
  dw?: number;
  dh?: number;
  dr?: number;
}

const VERTEX = /* glsl */ `
out vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const BOX_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec4 color;
uniform vec4 strokeColor;
uniform float strokePx;
uniform vec2 size;
uniform float margin;
uniform float radius;
uniform float blurPx;
uniform float opacity;
// A linear gradient from color to color2 along gradDir (useGrad = 1), across the box - or, with
// gradType = 1, radial from the centre to the box's edge.
uniform vec4 color2;
uniform vec2 gradDir;
uniform float useGrad;
uniform float gradType;
// The form (stageShapes): A is drawn; mid-morph, B (the form it's leaving) is blended in by
// 1 - shapeMix. Kinds: 0 rounded box, 1 ellipse, 2 polygon (verts, rounded by the radius), 3 ring or
// arc, 4 pie or donut. params: (B's radius px, inner ratio, sweep rad, start rad); A's radius is
// \`radius\`. caps: 1 round ends on an arc.
uniform float formA;
uniform float formB;
uniform float shapeMix;
uniform vec4 paramsA;
uniform vec4 paramsB;
uniform float capsA;
uniform float capsB;
uniform int countA;
uniform int countB;
// The outlines' points: row 0 for A, row 1 for B (a float texture, uploaded only when one changes).
uniform sampler2D vertTex;
// How far the outline reaches outside the edge (px): 0 inside, half its width centred, all of it outside.
uniform float strokeOut;
// A dashed (1) or dotted (2) outline: (style, dash length px, gap px, offset px - its march). Where
// along the edge a point is comes from the outline in row 2 of vertTex (cumulative length in z), or
// for rings and pies from the angle; perim is the edge's length.
uniform vec4 dash;
uniform float perim;
uniform int countD;
// GPU animated border: (kind: 0 none / 1 beam / 2 trace / 3 spin / 4 pulse, phase, param1, param2).
uniform vec4 borderAnim;
uniform vec4 borderAnimColor;
// A wipe (on = 1): a soft edge sweeping across the box toward a side - x right, y down, both 0..1
// over the box - showing a share of it (y: 0 nothing, 1 all). Kinds: 0 toward the right, 1 left,
// 2 up, 3 down, 4 out from the centre.
uniform vec4 wipe;
float wipeMask(vec2 q) {
  if (wipe.x < 0.5) return 1.0;
  float v = wipe.z < 0.5 ? q.x : wipe.z < 1.5 ? 1.0 - q.x : wipe.z < 2.5 ? 1.0 - q.y : wipe.z < 3.5 ? q.y : abs(q.x - 0.5) * 2.0;
  float f = 0.08;
  float edge = wipe.y * (1.0 + f);
  return 1.0 - smoothstep(edge - f, edge, v);
}
// A drop shadow (px): offset, Gaussian sigma; straight-alpha colour. Outside the box only, as CSS.
uniform vec4 shadowColor;
uniform vec2 shadowOffset;
uniform float shadowSigma;
// A picture over the fill (useMap = 1): uvScale fits it (cover/contain); blur reads a smaller mip.
uniform sampler2D map;
uniform float useMap;
uniform vec2 uvScale;
uniform float mapLod;
// The dot reveal (dotT < 1): cells dotCell px square fill with palette dots in random order, take the
// picture's colours, then grow and merge into it.
uniform float dotT;
uniform float dotCell;
uniform vec3 palette[4];
// Optional studio paper pattern over background fill: (kind: 0 none / 1 dots / 2 grid / 3 scanlines / 4 aurora, spacingPx, alpha, driftPx).
uniform vec4 bgPattern;
// Explicit RGB ink color for dots/grid/scanlines/aurora pattern.
uniform vec4 bgPatternColor;
// Studio backdrop effects: (vignette 0..1, spotlight glow 0..1, film grain 0..1, timeSec).
uniform vec4 bgEffects;
// Diagonal specular glass sheen sweep: (enabled 0/1, phase -1.5..1.5, angleRad, opacity 0..1).
uniform vec4 sheen;
// Subtle RGB chromatic split in px (0 = off).
uniform float chromatic;
// Directional optical motion blur vector in local element pixels (0,0 = off).
uniform vec2 motionVelPx;
in vec2 vUv;
out vec4 outColor;
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec4 picture(vec2 p, float lod) {
  vec2 uv = vec2(p.x / size.x * uvScale.x + 0.5, 0.5 - p.y / size.y * uvScale.y);
  vec2 inside = step(vec2(0.0), uv) * step(uv, vec2(1.0));
  vec4 t = textureLod(map, uv, lod);
  return vec4(t.rgb, t.a * inside.x * inside.y);
}
float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + r;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
float sdEllipse(vec2 p, vec2 ab) {
  ab = max(ab, vec2(0.5));
  float k0 = length(p / ab);
  float k1 = length(p / (ab * ab));
  return k1 > 0.0 ? k0 * (k0 - 1.0) / k1 : -min(ab.x, ab.y);
}
// Exact distance to a polygon (Inigo Quilez), negative inside.
vec2 vert(int i, int side) {
  return texelFetch(vertTex, ivec2(i, side), 0).xy;
}
float sdPoly(vec2 p, int side) {
  int n = side == 0 ? countA : countB;
  vec2 v0 = vert(0, side);
  float d = dot(p - v0, p - v0);
  float s = 1.0;
  for (int i = 0; i < ${MAX_VERTS}; i++) {
    if (i >= n) break;
    int j = i == 0 ? n - 1 : i - 1;
    vec2 vi = vert(i, side);
    vec2 vj = vert(j, side);
    vec2 e = vj - vi;
    vec2 w = p - vi;
    vec2 b = w - e * clamp(dot(w, e) / max(dot(e, e), 1e-6), 0.0, 1.0);
    d = min(d, dot(b, b));
    bvec3 c = bvec3(p.y >= vi.y, p.y < vj.y, e.x * w.y > e.y * w.x);
    if (all(c) || all(not(c))) s = -s;
  }
  return s * sqrt(d);
}
// An infinite wedge about +y with half-aperture (sin, cos) = sc.
float sdWedge(vec2 p, vec2 sc) {
  p.x = abs(p.x);
  float m = length(p - sc * max(dot(p, sc), 0.0));
  return m * sign(sc.y * p.x - sc.x * p.y);
}
float shapeDist(vec2 p, int side) {
  float form = side == 0 ? formA : formB;
  vec4 prm = side == 0 ? paramsA : paramsB;
  float rad = side == 0 ? radius : prm.x;
  vec2 hs = size * 0.5;
  if (form < 0.5) return sdRoundBox(p, hs, min(rad, min(hs.x, hs.y)));
  if (form < 1.5) return sdEllipse(p, hs);
  if (form < 2.5) return sdPoly(p, side) - rad;
  // Rings and pies are worked out where the box is a circle of radius R.
  float R = max(min(hs.x, hs.y), 0.5);
  vec2 q = p * vec2(R / max(hs.x, 0.5), R / max(hs.y, 0.5));
  float sweep = clamp(prm.z, 0.0, 6.2831853);
  float mid = prm.w + sweep * 0.5;
  vec2 dir = vec2(sin(mid), -cos(mid));
  vec2 l = vec2(dot(q, vec2(-dir.y, dir.x)), dot(q, dir));
  vec2 sc = vec2(sin(sweep * 0.5), cos(sweep * 0.5));
  float inner = clamp(prm.y, 0.0, 0.995);
  bool whole = sweep > 6.2825;
  if (form < 3.5) {
    float rb = R * (1.0 - inner) * 0.5;
    float ra = R - rb;
    float dRing = abs(length(q) - ra) - rb;
    if (whole) return dRing;
    if (sweep < 1e-4) return 1e6;
    float caps = side == 0 ? capsA : capsB;
    if (caps > 0.5) {
      vec2 a = vec2(abs(l.x), l.y);
      return ((sc.y * a.x > sc.x * a.y) ? length(a - sc * ra) : abs(length(a) - ra)) - rb;
    }
    return max(dRing, sdWedge(l, sc));
  }
  float d = length(q) - R;
  if (!whole) d = sweep < 1e-4 ? 1e6 : max(d, sdWedge(l, sc));
  if (inner > 0.0) d = max(d, R * inner - length(q));
  return d;
}
float dist(vec2 p) {
  return shapeMix >= 0.999 ? shapeDist(p, 0) : mix(shapeDist(p, 1), shapeDist(p, 0), shapeMix);
}
// How far along the edge (px) the point nearest p is.
float edgeParam(vec2 p) {
  if (countD == 0) {
    // Rings and pies: by angle, clockwise from the top, round the box's circle.
    float R = max(min(size.x, size.y) * 0.5, 0.5);
    vec2 q = p * vec2(R / max(size.x * 0.5, 0.5), R / max(size.y * 0.5, 0.5));
    float a = atan(q.x, -q.y);
    if (a < 0.0) a += 6.2831853;
    return a / 6.2831853 * perim;
  }
  float best = 1e20;
  float at = 0.0;
  for (int i = 0; i < ${MAX_VERTS}; i++) {
    if (i >= countD) break;
    int j = i + 1 >= countD ? 0 : i + 1;
    vec4 vi = texelFetch(vertTex, ivec2(i, 2), 0);
    vec2 vj = texelFetch(vertTex, ivec2(j, 2), 0).xy;
    vec2 e = vj - vi.xy;
    vec2 w = p - vi.xy;
    float h = clamp(dot(w, e) / max(dot(e, e), 1e-6), 0.0, 1.0);
    vec2 b = w - e * h;
    float dd = dot(b, b);
    if (dd < best) {
      best = dd;
      at = vi.z + h * length(e);
    }
  }
  return at;
}
// The share of the outline shown at p: dashes along the edge, or round dots on its centre line
// (cd: distance from the outline's centre line). The spacing is evened out so the pattern closes
// seamlessly round the shape.
float dashMask(vec2 p, float cd) {
  float period = max(1.0, dash.y + dash.z);
  float n = max(1.0, floor(perim / period + 0.5));
  float per = perim / n;
  float s = mod(edgeParam(p) + dash.w, per);
  if (dash.x < 1.5) {
    float len = dash.y * per / period;
    return clamp(min(s + 0.5, len - s + 0.5), 0.0, 1.0);
  }
  float r = strokePx * 0.5;
  return clamp(r - length(vec2(s - per * 0.5, cd)) + 0.5, 0.0, 1.0);
}
// Coverage of the inside of distance d: a one-pixel antialiased edge, widened by blur (a
// Gaussian's edge is about 2.5 sigma across).
float cover(float d, float w) {
  float a = clamp(0.5 - d / (2.0 * w), 0.0, 1.0);
  return a * a * (3.0 - 2.0 * a);
}
void main() {
  vec2 p = vUv * (size + 2.0 * margin) - margin - size * 0.5;
  float d = dist(p);
  float w = max(0.75, blurPx * 1.25);
  float velLen = length(motionVelPx);
  float outer;
  float inner;
  if (velLen > 0.6) {
    // 7-tap directional optical motion blur along the velocity vector for crisp vector shapes
    float oAcc = 0.0;
    float iAcc = 0.0;
    float wSum = 0.0;
    for (int k = -3; k <= 3; k++) {
      float fk = float(k) / 3.0;
      float wt = 1.0 - 0.45 * abs(fk);
      vec2 sp = p + motionVelPx * (fk * 0.5);
      float sd = dist(sp);
      oAcc += cover(sd - strokeOut, w) * wt;
      iAcc += (strokePx > 0.0 ? cover(sd - strokeOut + strokePx, w) : cover(sd - strokeOut, w)) * wt;
      wSum += wt;
    }
    outer = oAcc / wSum;
    inner = iAcc / wSum;
  } else {
    outer = cover(d - strokeOut, w);
    // The fill inside the outline; the outline (inside, on or outside the edge) over it.
    inner = strokePx > 0.0 ? cover(d - strokeOut + strokePx, w) : outer;
  }
  vec4 c = color;
  if (useGrad > 0.5) {
    float g;
    if (gradType > 0.5) {
      float rScale = max(0.35, gradDir.x);
      g = length(p / max(size * 0.5 * rScale, vec2(1.0)));
    } else {
      // 0 at the start corner side, 1 at the far side, for any direction.
      float span = abs(gradDir.x) * size.x + abs(gradDir.y) * size.y;
      g = dot(p, gradDir) / max(span, 1.0) + 0.5;
    }
    c = mix(color, color2, clamp(g, 0.0, 1.0));
  }
  vec4 fill = vec4(c.rgb, 1.0) * c.a;
  if (bgPattern.x > 0.5 && bgPattern.y > 2.0) {
    vec2 pp = p - vec2(bgPattern.w, bgPattern.w * 0.65);
    vec2 cell = mod(pp + bgPattern.y * 0.5, bgPattern.y) - bgPattern.y * 0.5;
    float pat = 0.0;
    if (bgPattern.x < 1.5) {
      float r = max(1.1, bgPattern.y * 0.055);
      pat = clamp(0.5 - (length(cell) - r), 0.0, 1.0);
    } else if (bgPattern.x < 2.5) {
      vec2 dg = abs(cell);
      pat = clamp(0.5 - (min(dg.x, dg.y) - 0.6), 0.0, 1.0);
    } else if (bgPattern.x < 3.5) {
      // Fine delicate OLED CRT micro-scanlines (subtle 1.5px dark line every ~4px, never heavy zebra bars)
      float lineStep = max(3.5, min(6.0, bgPattern.y * 0.11));
      float sy = mod(p.y + bgPattern.w * 0.4, lineStep) / lineStep;
      pat = smoothstep(0.62, 0.78, sy) * 0.65;
    } else {
      // Soft multi-lobe ambient studio aurora wash
      vec2 nq = p / max(size * 0.5, vec2(1.0));
      float tt = bgEffects.w * 0.45;
      vec2 c1 = vec2(-0.48 + 0.12 * sin(tt), -0.34 + 0.10 * cos(tt * 0.8));
      vec2 c2 = vec2(0.46 + 0.12 * cos(tt * 0.9), 0.36 + 0.10 * sin(tt * 0.7));
      float l1 = exp(-dot(nq - c1, nq - c1) * 1.9);
      float l2 = exp(-dot(nq - c2, nq - c2) * 1.8);
      pat = clamp((l1 + l2) * 0.62, 0.0, 1.0);
    }
    float pa = pat * bgPattern.z * c.a;
    fill = vec4(bgPatternColor.rgb, 1.0) * pa + fill * (1.0 - pa);
  }
  if (bgEffects.x > 0.001 || bgEffects.y > 0.001 || bgEffects.z > 0.001) {
    vec2 nq = p / max(size * 0.5, vec2(1.0));
    float r2 = dot(nq, nq);
    if (bgEffects.y > 0.001) {
      float spot = exp(-r2 * 1.65) * bgEffects.y * 0.34;
      fill.rgb = clamp(fill.rgb + vec3(spot) * fill.a, 0.0, 1.0);
    }
    if (bgEffects.x > 0.001) {
      float vig = clamp(smoothstep(0.32, 1.68, r2) * bgEffects.x * 0.74, 0.0, 0.88);
      fill.rgb *= (1.0 - vig);
    }
    if (bgEffects.z > 0.001) {
      float n = (hash12(floor(p + size * 0.5) + fract(bgEffects.w * 13.37) * 97.0) - 0.5) * bgEffects.z * 0.14;
      fill.rgb = clamp(fill.rgb + vec3(n) * fill.a, 0.0, 1.0);
    }
  }
  float merged = 1.0;
  if (useMap > 0.5) {
    vec4 t;
    if (velLen > 0.6) {
      vec4 mAcc = vec4(0.0);
      float mSum = 0.0;
      for (int k = -3; k <= 3; k++) {
        float fk = float(k) / 3.0;
        float wt = 1.0 - 0.4 * abs(fk);
        mAcc += picture(p + motionVelPx * (fk * 0.5), mapLod) * wt;
        mSum += wt;
      }
      t = mAcc / mSum;
    } else {
      t = picture(p, mapLod);
    }
    if (chromatic > 0.05) {
      vec4 tR = picture(p + vec2(chromatic, 0.0), mapLod);
      vec4 tB = picture(p - vec2(chromatic, 0.0), mapLod);
      t = vec4(tR.r, t.g, tB.b, max(t.a, max(tR.a, tB.a)));
    }
    fill = vec4(t.rgb, 1.0) * t.a + fill * (1.0 - t.a);
    if (dotT < 0.999) {
      vec2 q = p + size * 0.5;
      vec2 cell = floor(q / dotCell);
      vec2 centre = (cell + 0.5) * dotCell - size * 0.5;
      float r = hash12(cell);
      float pick = hash12(cell + 17.31);
      // Arrive (0-0.5), each cell at its own moment, popping in; take on the picture (0.4-0.75);
      // grow and merge into it (0.72-1).
      float pop = clamp((dotT / 0.5 - r * 0.92) / 0.08, 0.0, 1.0);
      float tint = clamp((dotT - 0.4 - r * 0.2) / 0.15, 0.0, 1.0);
      merged = smoothstep(0.72, 1.0, dotT);
      vec3 hue = pick < 0.25 ? palette[0] : pick < 0.5 ? palette[1] : pick < 0.75 ? palette[2] : palette[3];
      vec4 under = picture(centre, log2(max(1.0, dotCell)));
      vec3 dotRgb = mix(hue, under.rgb, tint);
      float dotA = mix(1.0, under.a, tint);
      float radius = dotCell * (0.34 * pop + 0.5 * merged);
      float cov = clamp(0.5 - (length(p - centre) - radius), 0.0, 1.0) * step(0.001, pop);
      vec4 dotted = vec4(dotRgb, 1.0) * dotA * cov;
      fill = mix(dotted, fill, merged * merged);
    }
  }
  if (sheen.x > 0.5 && sheen.w > 0.001) {
    vec2 nq = p / max(size * 0.5, vec2(1.0));
    float proj = dot(nq, vec2(cos(sheen.z), sin(sheen.z)));
    float band = exp(-pow((proj - sheen.y) * 3.6, 2.0)) * sheen.w;
    fill.rgb = clamp(fill.rgb + vec3(band) * fill.a, 0.0, 1.0);
  }
  vec4 strokeCol = strokeColor;
  float strokeAnimMask = 1.0;
  if (borderAnim.x > 0.5 && strokePx > 0.0) {
    float uPerim = fract(edgeParam(p) / max(perim, 1.0));
    if (borderAnim.x < 1.5) {
      // 1: Beam / Snake racing around the perimeter (negative z = counter-clockwise)
      float beamLen = max(abs(borderAnim.z), 0.05);
      float behind = borderAnim.z >= 0.0 ? fract(borderAnim.y - uPerim) : fract(uPerim - borderAnim.y);
      float headEdge = smoothstep(0.0, 0.014, behind);
      float tailFade = pow(clamp(1.0 - behind / beamLen, 0.0, 1.0), 1.55);
      float beam = headEdge * tailFade;
      float trackA = borderAnim.w;
      float combinedA = max(trackA, beam);
      vec3 beamRgb = mix(strokeColor.rgb, borderAnimColor.rgb, smoothstep(0.32, 1.0, beam));
      vec3 finalRgb = mix(strokeColor.rgb, beamRgb, clamp(beam / max(combinedA, 1e-4), 0.0, 1.0));
      strokeCol = vec4(clamp(finalRgb + borderAnimColor.rgb * (0.28 * beam * beam), 0.0, 1.0), strokeColor.a * combinedA);
    } else if (borderAnim.x < 2.5) {
      // 2: Trace / Draw-On around perimeter (0..1) with luminous tip
      float prog = borderAnim.y;
      float pos = borderAnim.z > 0.5 ? (1.0 - uPerim) : uPerim;
      float vis = 1.0 - smoothstep(prog - 0.012, prog + 0.002, pos);
      float tip = (prog > 0.005 && prog < 0.995) ? exp(-pow((pos - prog) / 0.032, 2.0)) : 0.0;
      strokeCol = vec4(mix(strokeColor.rgb, borderAnimColor.rgb, clamp(tip * 0.85, 0.0, 1.0)), strokeColor.a);
      strokeAnimMask = vis;
    } else if (borderAnim.x < 3.5) {
      // 3: Spin — seamless rotating 2-color gradient around the perimeter
      float sU = fract(uPerim - borderAnim.y);
      float mixK = 0.5 - 0.5 * cos(sU * 6.2831853);
      strokeCol = vec4(mix(strokeColor.rgb, borderAnimColor.rgb, mixK), strokeColor.a);
    } else {
      // 4: Pulse — smooth luminous breathing border
      float pk = borderAnim.y;
      strokeCol = vec4(mix(strokeColor.rgb, borderAnimColor.rgb, pk * 0.65), strokeColor.a * (0.36 + 0.64 * pk));
    }
  }
  vec4 ring = vec4(strokeCol.rgb, 1.0) * strokeCol.a * (outer - inner) * strokeAnimMask;
  vec4 body;
  if ((dash.x > 0.5 || borderAnim.x > 0.5) && strokePx > 0.0) {
    // Broken or animated outline: the fill runs cleanly to the edge under it, showing through gaps/trails.
    if (dash.x > 0.5) {
      float cd = d - strokeOut + strokePx * 0.5;
      float m = dashMask(p, cd) * strokeAnimMask;
      ring = vec4(strokeCol.rgb, 1.0) * strokeCol.a * (dash.x < 1.5 ? (outer - inner) * m : m);
    }
    fill *= cover(d, w);
    body = ring * merged + fill * (1.0 - ring.a * merged);
  } else {
    fill *= inner;
    body = fill + ring * merged;
  }
  // A box thinner than a pixel covers only that much of one - an empty bar draws nothing.
  float thin = clamp(min(size.x, size.y), 0.0, 1.0);
  if (shadowColor.a > 0.0) {
    // The Gaussian's edge through the normal CDF (logistic approximation), from the distance to
    // the offset box - exact along the sides, close at the corners.
    float ds = dist(p - shadowOffset) - strokeOut;
    float sh = 1.0 / (1.0 + exp(1.702 * ds / max(shadowSigma, 0.5)));
    body += vec4(shadowColor.rgb, 1.0) * shadowColor.a * sh * (1.0 - outer) * merged;
  }
  outColor = body * opacity * thin * wipeMask((p + size * 0.5) / max(size, vec2(1.0)));
}`;

// The Gaussian disc both texture shaders blur with: 32 taps over 3 sigma, from the mip level whose
// texels are about as far apart as the taps, so a wide blur stays smooth. Reads outside `rect`
// (an atlas cell) count as empty.
const BLUR_GLSL = /* glsl */ `
vec4 cellSample(sampler2D map, vec2 uv, vec4 rect, float lod) {
  vec2 inside = step(rect.xy, uv) * step(uv, rect.zw);
  return textureLod(map, uv, lod) * inside.x * inside.y;
}
vec4 blurred(sampler2D map, vec2 uv, vec4 rect, vec2 texSize, float sigma) {
  if (sigma < 0.35) return cellSample(map, uv, rect, 0.0);
  float lod = max(0.0, log2(sigma) - 0.5);
  vec4 acc = vec4(0.0);
  float total = 0.0;
  for (int i = 0; i < 32; i++) {
    float r = sqrt((float(i) + 0.5) / 32.0);
    float a = float(i) * 2.39996323;
    vec2 o = vec2(cos(a), sin(a)) * r * sigma * 3.0 / texSize;
    float w = exp(-r * r * 4.5);
    acc += cellSample(map, uv + o, rect, lod) * w;
    total += w;
  }
  return acc / total;
}`;

// A whole-text raster (premultiplied), tinted when it was drawn white.
const RASTER_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D map;
uniform vec2 texSize;
uniform vec4 tint;
uniform float useTint;
uniform float opacity;
uniform float blurPx;
uniform vec2 motionVelPx;
// Active Typography split-color traversal: splitParams = (enabled 0/1, progress 0..1, angleRad, halftoneCellPx)
uniform vec4 splitColor;
uniform vec4 splitParams;
in vec2 vUv;
out vec4 outColor;
${BLUR_GLSL}
// A wipe (on = 1): a soft edge sweeping across the box toward a side - x right, y down, both 0..1
// over the box - showing a share of it (y: 0 nothing, 1 all). Kinds: 0 toward the right, 1 left,
// 2 up, 3 down, 4 out from the centre.
uniform vec4 wipe;
float wipeMask(vec2 q) {
  if (wipe.x < 0.5) return 1.0;
  float v = wipe.z < 0.5 ? q.x : wipe.z < 1.5 ? 1.0 - q.x : wipe.z < 2.5 ? 1.0 - q.y : wipe.z < 3.5 ? q.y : abs(q.x - 0.5) * 2.0;
  float f = 0.08;
  float edge = wipe.y * (1.0 + f);
  return 1.0 - smoothstep(edge - f, edge, v);
}
void main() {
  vec4 c;
  float velLen = length(motionVelPx);
  if (velLen > 0.6) {
    vec2 stepUv = motionVelPx / max(texSize, vec2(1.0));
    vec4 acc = vec4(0.0);
    float wSum = 0.0;
    float lod = max(0.0, log2(max(1.0, blurPx * 0.6)));
    for (int i = -4; i <= 4; i++) {
      float fi = float(i) / 4.0;
      float wt = 1.0 - 0.45 * abs(fi);
      vec2 suv = vUv + stepUv * (fi * 0.5);
      acc += (blurPx > 0.6 ? blurred(map, suv, vec4(0.0, 0.0, 1.0, 1.0), texSize, blurPx * 0.6) : cellSample(map, suv, vec4(0.0, 0.0, 1.0, 1.0), lod)) * wt;
      wSum += wt;
    }
    c = acc / wSum;
  } else {
    c = blurred(map, vUv, vec4(0.0, 0.0, 1.0, 1.0), texSize, blurPx);
  }
  if (useTint > 0.5) c = vec4(tint.rgb * c.a, c.a) * tint.a;
  if (splitParams.x > 0.5 && c.a > 1e-4) {
    vec2 nq = vUv - vec2(0.5);
    vec2 dir = vec2(cos(splitParams.z), sin(splitParams.z));
    float proj = dot(nq, dir) + 0.5;
    float edge = splitParams.y * 1.16 - 0.08;
    float splitMask;
    if (splitParams.w > 1.5) {
      vec2 px = vUv * texSize;
      float cell = splitParams.w;
      vec2 cc = (floor(px / cell) + 0.5) * cell;
      float dDot = length(px - cc) / (cell * 0.72);
      float band = clamp((edge - proj) / 0.16 + 0.5, 0.0, 1.0);
      splitMask = band >= 0.99 ? 1.0 : band <= 0.01 ? 0.0 : smoothstep(band + 0.08, band - 0.08, dDot);
    } else {
      float aa = 1.25 / max(min(texSize.x, texSize.y), 1.0);
      splitMask = 1.0 - smoothstep(edge - aa, edge + aa, proj);
    }
    vec3 colA = c.rgb / c.a;
    vec3 mixedRgb = mix(colA, splitColor.rgb, splitMask * splitColor.a);
    c = vec4(mixedRgb * c.a, c.a);
  }
  outColor = c * opacity * wipeMask(vUv);
}`;

// Cinetic GPU beat-transition compositor shader:
//   kind 1 = seam (Open a Seam: parts Shot A along X/Y with edge bend & shadow, reveals sharp Shot B)
//   kind 2 = halftone (Printed-dot crossing wave)
//   kind 3 = bands (Moving staggered columns/rows with directional motion blur)
//   kind 4 = coarseCut (Resolution/pixel-grid collapse -> hard cut at peak -> crisp recovery)
//   kind 5 = advancingMatte (Organic stepped matte front with luminous accent leading edge)
const CINETIC_TRANSITION_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D texA;
uniform sampler2D texB;
uniform vec2 res;
uniform float progress;
uniform float kind;
uniform float axis;
uniform float density;
uniform vec4 accentColor;
in vec2 vUv;
out vec4 outColor;

float easeInOutCubic(float x) {
  x = clamp(x, 0.0, 1.0);
  return x < 0.5 ? 4.0 * x * x * x : 1.0 - pow(-2.0 * x + 2.0, 3.0) / 2.0;
}
float easeOutExpo(float x) {
  x = clamp(x, 0.0, 1.0);
  return x >= 1.0 ? 1.0 : 1.0 - pow(2.0, -10.0 * x);
}

void main() {
  vec2 uv = vUv;
  float t = clamp(progress, 0.0, 1.0);

  if (kind < 1.5) {
    // 1: OPEN A SEAM (Cinetic split)
    float open = easeOutExpo(t) * 0.54;
    float coord = axis < 0.5 ? uv.x : uv.y;
    float cross = axis < 0.5 ? uv.y : uv.x;
    float dist = abs(coord - 0.5);
    float sgn = coord >= 0.5 ? 1.0 : -1.0;
    // Slight curved lip along the parted seam
    float edgeGap = open * (0.94 + 0.06 * sin(cross * 3.14159265));
    if (dist < edgeGap) {
      outColor = texture(texB, uv);
      // Subtle ambient occlusion lip right next to the parting edge
      float lip = smoothstep(0.0, 0.035, edgeGap - dist);
      outColor.rgb *= mix(0.84, 1.0, lip);
      return;
    }
    vec2 shift = axis < 0.5 ? vec2(sgn * edgeGap, 0.0) : vec2(0.0, sgn * edgeGap);
    vec2 sampleUv = clamp(uv - shift, 0.0, 1.0);
    outColor = texture(texA, sampleUv);
    return;
  }

  if (kind < 2.5) {
    // 2: HALFTONE CROSSING (Cinetic Halftone)
    float cellPx = max(10.0, density > 1.0 ? density : 22.0);
    vec2 px = uv * res;
    vec2 cellIdx = floor(px / cellPx);
    vec2 cellCenter = (cellIdx + 0.5) * cellPx;
    float distToDot = length(px - cellCenter) / (cellPx * 0.72);
    float waveCoord = axis < 0.5 ? (cellCenter.x / max(res.x, 1.0)) : (cellCenter.y / max(res.y, 1.0));
    float sweep = t * 1.45 - 0.22;
    float local = clamp((sweep - waveCoord) / 0.28, 0.0, 1.0);
    float dotRadius = smoothstep(0.0, 1.0, local);
    float mask = local >= 0.995 ? 1.0 : local <= 0.005 ? 0.0 : smoothstep(dotRadius + 0.06, dotRadius - 0.06, distToDot);
    vec4 a = texture(texA, uv);
    vec4 b = texture(texB, uv);
    outColor = mix(a, b, mask);
    return;
  }

  if (kind < 3.5) {
    // 3: MOVING STAGGERED BANDS WITH DIRECTIONAL MOTION BLUR (Cinetic bands)
    float count = max(3.0, min(16.0, density > 1.0 ? density : 6.0));
    float primary = axis < 0.5 ? uv.x : uv.y;
    float idx = floor(primary * count);
    float lag = 0.36;
    float bandStart = (idx / max(1.0, count - 1.0)) * lag;
    float u = clamp((t - bandStart) / (1.0 - lag), 0.0, 1.0);
    float e = easeInOutCubic(u);
    float dir = mod(idx, 2.0) < 0.5 ? 1.0 : -1.0;
    // Instantaneous speed peaks at u = 0.5 -> drives directional blur inside the moving band
    float speed = 4.0 * u * (1.0 - u);
    vec2 travelAxis = axis < 0.5 ? vec2(0.0, 1.0) : vec2(1.0, 0.0);
    float blurSpan = speed * 0.045;
    vec4 acc = vec4(0.0);
    float wSum = 0.0;
    for (int k = -3; k <= 3; k++) {
      float fk = float(k) / 3.0;
      float wt = 1.0 - 0.4 * abs(fk);
      vec2 j = travelAxis * (fk * blurSpan);
      vec2 uvA = uv + travelAxis * (dir * e) + j;
      vec2 uvB = uv - travelAxis * (dir * (1.0 - e)) + j;
      bool inA = uvA.x >= 0.0 && uvA.x <= 1.0 && uvA.y >= 0.0 && uvA.y <= 1.0;
      vec4 sampleCol = inA ? texture(texA, uvA) : texture(texB, clamp(uvB, 0.0, 1.0));
      acc += sampleCol * wt;
      wSum += wt;
    }
    outColor = acc / wSum;
    return;
  }

  if (kind < 4.5) {
    // 4: COARSE / PIXEL-GRID CUT (Cinetic coarse_cut)
    float peak = 0.44;
    float maxCell = max(12.0, density > 1.0 ? density : 38.0);
    float amt = t < peak ? easeInOutCubic(t / peak) : easeInOutCubic(1.0 - (t - peak) / (1.0 - peak));
    float cell = max(1.0, mix(1.0, maxCell, amt * amt));
    vec2 px = (floor(uv * res / cell) + 0.5) * cell;
    vec2 qUv = clamp(px / max(res, vec2(1.0)), 0.0, 1.0);
    outColor = t < peak ? texture(texA, qUv) : texture(texB, qUv);
    return;
  }

  // 5: ADVANCING MATTE WITH LUMINOUS ACCENT EDGE (Cinetic Front)
  float primary = axis < 0.5 ? uv.x : uv.y;
  float cross = axis < 0.5 ? uv.y : uv.x;
  // Multi-harmonic stepped organic contour
  float stepBand = floor(cross * 14.0) / 14.0;
  float jag = 0.045 * sin(stepBand * 19.0) + 0.025 * cos(cross * 31.0);
  float front = easeInOutCubic(t) * 1.24 - 0.12 + jag;
  float d = front - primary;
  float mask = smoothstep(-0.012, 0.012, d);
  vec4 a = texture(texA, uv);
  vec4 b = texture(texB, uv);
  vec4 comp = mix(a, b, mask);
  // Crisp luminous accent ribbon riding just ahead of the advancing front
  float ribbon = exp(-pow((d - 0.008) / 0.026, 2.0)) * (1.0 - smoothstep(0.88, 1.0, t)) * smoothstep(0.0, 0.08, t);
  comp.rgb = mix(comp.rgb, accentColor.rgb, clamp(ribbon * 0.85, 0.0, 0.9));
  outColor = comp;
}`;

// Letters of a morphing text, one instance each: iRect = its quad in the element's box (stage
// units), iUv = its atlas cell, iTint = straight rgba, iParams = (opacity, blur sigma in px).
const GLYPH_VERTEX = /* glsl */ `
uniform vec2 boxSize;
in vec4 iRect;
in vec4 iUv;
in vec4 iTint;
in vec2 iParams;
out vec2 vUv;
out vec2 vBoxUv;
out vec4 vCell;
out vec4 vTint;
out vec2 vParams;
void main() {
  vec2 q = position.xy + 0.5;
  vUv = mix(iUv.xy, iUv.zw, q);
  vCell = iUv;
  vTint = iTint;
  vParams = iParams;
  vec2 local = iRect.xy + q * iRect.zw;
  vBoxUv = local / max(boxSize, vec2(1.0));
  gl_Position = projectionMatrix * modelViewMatrix * vec4(local, 0.0, 1.0);
}`;

const GLYPH_FRAGMENT = /* glsl */ `
precision highp float;
uniform sampler2D map;
uniform vec2 texSize;
uniform vec2 boxPx;
uniform float opacity;
uniform vec4 splitColor;
uniform vec4 splitParams;
in vec2 vUv;
in vec2 vBoxUv;
in vec4 vCell;
in vec4 vTint;
in vec2 vParams;
out vec4 outColor;
${BLUR_GLSL}
void main() {
  float a = blurred(map, vUv, vCell, texSize, vParams.y).a;
  vec3 rgb = vTint.rgb;
  if (splitParams.x > 0.5) {
    vec2 nq = vBoxUv - vec2(0.5);
    vec2 dir = vec2(cos(splitParams.z), sin(splitParams.z));
    float proj = dot(nq, dir) + 0.5;
    float edge = splitParams.y * 1.16 - 0.08;
    float splitMask;
    if (splitParams.w > 1.5) {
      vec2 px = vBoxUv * boxPx;
      float cell = splitParams.w;
      vec2 cc = (floor(px / cell) + 0.5) * cell;
      float dDot = length(px - cc) / (cell * 0.72);
      float band = clamp((edge - proj) / 0.16 + 0.5, 0.0, 1.0);
      splitMask = band >= 0.99 ? 1.0 : band <= 0.01 ? 0.0 : smoothstep(band + 0.08, band - 0.08, dDot);
    } else {
      float aa = 1.25 / max(min(boxPx.x, boxPx.y), 1.0);
      splitMask = 1.0 - smoothstep(edge - aa, edge + aa, proj);
    }
    rgb = mix(rgb, splitColor.rgb, splitMask * splitColor.a);
  }
  outColor = vec4(rgb, 1.0) * (a * vTint.a * vParams.x * opacity);
}`;

// A connector: a line `lenPx` long along the quad's x (vUv.x over the line grown by `margin` px
// each end), `thick` px across - solid with round caps, round dots, or round-ended dashes, `period`
// px apart and moved along by `flow` px. Only the first `drawn` of it shows (it draws itself on).
const LINE_FRAGMENT = /* glsl */ `
precision highp float;
uniform vec4 color;
uniform float opacity;
uniform float lenPx;
uniform float thick;
uniform float margin;
uniform float drawn;
uniform float lineStyle;
uniform float period;
uniform float flow;
// Dots: every rhythm-th dot full size, the ones between small (0 = all full).
uniform float rhythm;
in vec2 vUv;
out vec4 outColor;
void main() {
  float u = vUv.x * (lenPx + 2.0 * margin) - margin;
  float v = (vUv.y - 0.5) * (thick + 2.0 * margin);
  float r = thick * 0.5;
  float end = lenPx * drawn;
  // Everything stays inside [0, end], round ends included: a dot nearing either end shrinks
  // away (flowing dots arrive and leave whole, never sliced), a dash is cut back to it with
  // round caps.
  float d;
  if (lineStyle < 0.5) {
    float cu = clamp(u, min(r, end * 0.5), max(end - r, end * 0.5));
    float rr = min(r, end * 0.5);
    d = length(vec2(u - cu, v)) - rr;
  } else if (lineStyle < 1.5) {
    float pu = mod(u - flow, period) - period * 0.5;
    float c = u - pu;
    float big = rhythm > 0.5 ? (mod(floor((u - flow) / period), rhythm) < 0.5 ? 1.0 : 0.4) : 1.0;
    float rr = r * big * clamp(min(c, end - c) / r, 0.0, 1.0);
    d = rr > 0.0 ? length(vec2(pu, v)) - rr : 1e4;
  } else {
    float pu = mod(u - flow, period);
    float a = max(u - pu + r, r);
    float b = min(u - pu + max(r, period * 0.55 - r), end - r);
    d = b >= a ? length(vec2(u - clamp(u, a, b), v)) - r : 1e4;
  }
  float a = clamp(0.5 - d, 0.0, 1.0) * color.a * opacity;
  outColor = vec4(color.rgb * a, a);
}`;

const premultipliedBlend = {
  // The y-down camera mirrors the projection, which turns every quad's winding round - draw both sides.
  side: THREE.DoubleSide,
  transparent: true,
  depthTest: false,
  depthWrite: false,
  blending: THREE.CustomBlending,
  blendSrc: THREE.OneFactor,
  blendDst: THREE.OneMinusSrcAlphaFactor,
  blendSrcAlpha: THREE.OneFactor,
  blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
} as const;

// Three rows of outline points (RG = x, y in px; B = length along the outline so far), read exactly
// by texelFetch: A's outline, B's, and the edge a dashed outline is measured along.
function vertTexture(): THREE.DataTexture {
  const t = new THREE.DataTexture(new Float32Array(MAX_VERTS * 3 * 4), MAX_VERTS, 3, THREE.RGBAFormat, THREE.FloatType);
  t.minFilter = THREE.NearestFilter;
  t.magFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

const boxMaterial = () =>
  new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERTEX,
    fragmentShader: BOX_FRAGMENT,
    uniforms: {
      color: { value: new THREE.Vector4() },
      strokeColor: { value: new THREE.Vector4() },
      strokePx: { value: 0 },
      size: { value: new THREE.Vector2() },
      margin: { value: 0 },
      radius: { value: 0 },
      blurPx: { value: 0 },
      opacity: { value: 1 },
      color2: { value: new THREE.Vector4() },
      gradDir: { value: new THREE.Vector2(0, 1) },
      useGrad: { value: 0 },
      gradType: { value: 0 },
      formA: { value: 0 },
      formB: { value: 0 },
      shapeMix: { value: 1 },
      paramsA: { value: new THREE.Vector4(0, 0, Math.PI * 2, 0) },
      paramsB: { value: new THREE.Vector4(0, 0, Math.PI * 2, 0) },
      capsA: { value: 1 },
      capsB: { value: 1 },
      countA: { value: 0 },
      countB: { value: 0 },
      vertTex: { value: vertTexture() },
      strokeOut: { value: 0 },
      dash: { value: new THREE.Vector4() },
      perim: { value: 1 },
      countD: { value: 0 },
      borderAnim: { value: new THREE.Vector4(0, 0, 0, 0) },
      borderAnimColor: { value: new THREE.Vector4(1, 1, 1, 1) },
      wipe: { value: new THREE.Vector4() },
      shadowColor: { value: new THREE.Vector4() },
      shadowOffset: { value: new THREE.Vector2() },
      shadowSigma: { value: 1 },
      map: { value: null },
      useMap: { value: 0 },
      uvScale: { value: new THREE.Vector2(1, 1) },
      mapLod: { value: 0 },
      dotT: { value: 1 },
      dotCell: { value: 16 },
      palette: { value: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()] },
      bgPattern: { value: new THREE.Vector4(0, 48, 0, 0) },
      bgPatternColor: { value: new THREE.Vector4(1, 1, 1, 1) },
      bgEffects: { value: new THREE.Vector4(0, 0, 0, 0) },
      sheen: { value: new THREE.Vector4(0, 0, 0.4, 0.22) },
      chromatic: { value: 0 },
      motionVelPx: { value: new THREE.Vector2(0, 0) },
    },
    ...premultipliedBlend,
  });

function applyBlendMode(mat: THREE.ShaderMaterial, mode: StageBlendMode | undefined): void {
  if (!mode || mode === "normal") {
    mat.blendSrc = THREE.OneFactor;
    mat.blendDst = THREE.OneMinusSrcAlphaFactor;
    mat.blendSrcAlpha = THREE.OneFactor;
    mat.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  } else if (mode === "add") {
    mat.blendSrc = THREE.OneFactor;
    mat.blendDst = THREE.OneFactor;
    mat.blendSrcAlpha = THREE.OneFactor;
    mat.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  } else if (mode === "screen") {
    mat.blendSrc = THREE.OneFactor;
    mat.blendDst = THREE.OneMinusSrcColorFactor;
    mat.blendSrcAlpha = THREE.OneFactor;
    mat.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  } else if (mode === "multiply") {
    mat.blendSrc = THREE.DstColorFactor;
    mat.blendDst = THREE.OneMinusSrcAlphaFactor;
    mat.blendSrcAlpha = THREE.OneFactor;
    mat.blendDstAlpha = THREE.OneMinusSrcAlphaFactor;
  }
}

const rasterMaterial = () =>
  new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERTEX,
    fragmentShader: RASTER_FRAGMENT,
    uniforms: { map: { value: null }, texSize: { value: new THREE.Vector2(1, 1) }, tint: { value: new THREE.Vector4(1, 1, 1, 1) }, useTint: { value: 0 }, opacity: { value: 1 }, blurPx: { value: 0 }, motionVelPx: { value: new THREE.Vector2(0, 0) }, splitColor: { value: new THREE.Vector4(1, 1, 1, 1) }, splitParams: { value: new THREE.Vector4(0, 0, 0, 0) }, wipe: { value: new THREE.Vector4() } },
    ...premultipliedBlend,
  });

const transitionMaterial = () =>
  new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERTEX,
    fragmentShader: CINETIC_TRANSITION_FRAGMENT,
    uniforms: {
      texA: { value: null },
      texB: { value: null },
      res: { value: new THREE.Vector2(1920, 1080) },
      progress: { value: 0 },
      kind: { value: 1 },
      axis: { value: 0 },
      density: { value: 6 },
      accentColor: { value: new THREE.Vector4(0.23, 0.51, 0.96, 1) },
    },
    depthTest: false,
    depthWrite: false,
    transparent: false,
  });

const lineMaterial = () =>
  new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: VERTEX,
    fragmentShader: LINE_FRAGMENT,
    uniforms: {
      color: { value: new THREE.Vector4() },
      opacity: { value: 1 },
      lenPx: { value: 1 },
      thick: { value: 1 },
      margin: { value: 2 },
      drawn: { value: 1 },
      lineStyle: { value: 0 },
      period: { value: 8 },
      flow: { value: 0 },
      rhythm: { value: 0 },
    },
    ...premultipliedBlend,
  });

const glyphMaterial = () =>
  new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: GLYPH_VERTEX,
    fragmentShader: GLYPH_FRAGMENT,
    uniforms: {
      map: { value: null },
      texSize: { value: new THREE.Vector2(1, 1) },
      boxSize: { value: new THREE.Vector2(100, 100) },
      boxPx: { value: new THREE.Vector2(100, 100) },
      opacity: { value: 1 },
      splitColor: { value: new THREE.Vector4(1, 1, 1, 1) },
      splitParams: { value: new THREE.Vector4(0, 0, 0, 0) },
    },
    ...premultipliedBlend,
  });

function canvasTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(canvas);
  t.flipY = false;
  t.premultiplyAlpha = true;
  t.colorSpace = THREE.NoColorSpace;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  return t;
}

// A colour as straight rgba 0..1 - the engine's numbers when it gave them, else parsed.
function setRgba(out: THREE.Vector4, rgba: [number, number, number, number] | undefined, css: string | undefined): THREE.Vector4 {
  if (rgba) return out.set(rgba[0], rgba[1], rgba[2], rgba[3]);
  const c = parseStageColor(css) ?? [0, 0, 0, 0];
  return out.set(c[0] / 255, c[1] / 255, c[2] / 255, c[3]);
}

// The reveal's dots before they take on the picture - the reference film's warm pinks and violets.
const DOT_PALETTE = ["#e8559d", "#f29a3f", "#a65ee6", "#d64bc4"];

const lookOf = (e: StageElement): StageTextLook =>
  e.textLook ??
  (e.kind === "shape"
    ? { fontSize: 34, bold: true, textAlign: "center", verticalAlign: "middle", paddingX: 20, paddingY: 12 }
    : { fontSize: 40 });

function autoShapeInk(fillCss?: string): string {
  const rgba = parseStageColor(fillCss);
  if (!rgba || rgba[3] < 0.35) return "#0f172a";
  const lum = (0.2126 * rgba[0] + 0.7152 * rgba[1] + 0.0722 * rgba[2]) / 255;
  return lum > 0.6 ? "#0f172a" : "#ffffff";
}
// The most blur an element itself gets (entering, leaving, its own) - room round its raster.
const elementBlurMost = (e: StageElement) => Math.max(DEFAULT_ENTER.blur, DEFAULT_EXIT.blur, e.enter?.blur ?? 0, e.exit?.blur ?? 0, e.props.blur);
// A raster's empty margin: room for three sigma of blur, plus a pixel.
const rasterMargin = (e: StageElement) => Math.ceil(elementBlurMost(e) * 3 + 2);
// An atlas cell's margin: the element's blur plus a morphing letter's own.
const atlasMargin = (e: StageElement) => Math.ceil((elementBlurMost(e) + lookOf(e).fontSize * 0.35) * 3 + 2);

type Mesh = THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

interface Raster {
  layout: MeasuredText;
  canvas: HTMLCanvasElement;
  texture: THREE.CanvasTexture;
  tinted: boolean;
}

// Per-letter data: place (4), atlas cell (4), colour (4), opacity + blur (2).
const GLYPH_ATTRS = [
  ["iRect", 4],
  ["iUv", 4],
  ["iTint", 4],
  ["iParams", 2],
] as const;
// Buffer sets a letter batch rotates through. Writing into a buffer the GPU may still be reading
// from the frame before makes the driver wait for it (on Direct3D, under ANGLE, a stall of tens of
// milliseconds at 4K); three sets means the one written is always idle.
const GLYPH_BUFFERING = 3;

interface GlyphBuffers {
  geometry: THREE.InstancedBufferGeometry;
  attrs: THREE.InstancedBufferAttribute[];
  // The data version each attribute holds.
  versions: number[];
}

interface GlyphBatch {
  mesh: Mesh;
  capacity: number;
  sets: GlyphBuffers[];
  turn: number;
  // This frame's data, and its version per attribute (bumped only when something actually changed -
  // a clock's letters mostly stay put, and unchanged data isn't uploaded at all).
  staging: Float32Array[];
  versions: number[];
}

interface ElementGfx {
  // A connector's line.
  line?: Mesh;
  // An icon, drawn white once for its size (and tinted).
  icon?: { key: string; canvas: HTMLCanvasElement; texture: THREE.CanvasTexture };
  // An equation, drawn at this resolution (and every frame while it rewrites itself).
  math?: { key: string; canvas: HTMLCanvasElement; texture: THREE.CanvasTexture; mesh: Mesh; shape: string; plan?: { from: string; to: string; plan: MathMorphPlan } };
  // A graph, drawn at this resolution - every frame while it animates, else only when it changes.
  graph?: { key: string; canvas: HTMLCanvasElement; texture: THREE.CanvasTexture; mesh: Mesh; shape: string };
  // A multi-point Bezier path ribbon rendered onto a crisp high-DPI canvas.
  path?: { key: string; canvas: HTMLCanvasElement; texture: THREE.CanvasTexture; mesh: Mesh; shape: string };
  // A photorealistic device mockup bezel + screen rendered cleanly on a high-DPI canvas.
  device?: { key: string; canvas: HTMLCanvasElement; texture: THREE.CanvasTexture; mesh: Mesh; shape: string };
  // An expanding shockwave impact ring.
  shockwave?: Mesh;
  // Cinetic Light-on-Contact additive emissive spill halo.
  lightSpill?: Mesh;
  box: Mesh | null;
  text: Mesh | null;
  // Every prepared text state, by key; plus one canvas a live text is redrawn into.
  rasters: Map<string, Raster>;
  live: Raster | null;
  glyphs: GlyphBatch | null;
}

interface SharedAtlas {
  atlas: GlyphAtlas;
  texture: THREE.CanvasTexture;
}

export class StageRenderer {
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera(0, 1, 0, 1, -10, 10);
  private readonly quad = new THREE.PlaneGeometry(1, 1);
  private readonly background: Mesh;
  private readonly gfx = new Map<string, ElementGfx>();
  private readonly atlases = new Map<string, SharedAtlas>();
  private readonly layoutCache = new Map<string, MeasuredText>();
  // The scenes whose resources are kept (prepareAll) - the one playing and those about to.
  private prepared: CompiledStage[] = [];
  // Elements shifted while being dragged in the editor (setOffset) - moved at draw time, with
  // everything inside them, so a drag never waits on the scene recompiling. A resize or turn by a
  // handle (dw, dh, dr) changes the element itself only.
  private readonly offsets = new Map<string, StageOffset>();
  // Work done since the counters were last read - for tests and profiling.
  readonly stats = { rasters: 0, atlases: 0 };
  private pxWidth = 1;
  private pxHeight = 1;
  private readonly m4 = new THREE.Matrix4();
  private readonly tmp = new THREE.Matrix4();

  constructor(canvas: HTMLCanvasElement, pxWidth: number, pxHeight: number) {
    this.renderer = new THREE.WebGLRenderer({ canvas, alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true });
    this.renderer.setClearColor(0x000000, 0);
    this.background = this.mesh(boxMaterial());
    this.setSize(pxWidth, pxHeight);
    // Compile every shader program now rather than on the first frame that needs it (a visible
    // hitch of up to half a second otherwise). compile() only visits visible objects, and a program
    // is freed with the last material using it - so these stay, hidden, for the renderer's life.
    this.warm = [this.background, this.mesh(rasterMaterial()), this.glyphBatch(1).mesh, this.mesh(lineMaterial())];
    for (const m of this.warm) m.visible = true;
    this.renderer.compile(this.scene, this.camera);
    for (const m of this.warm) m.visible = false;
  }

  private readonly warm: Mesh[];

  // Device pixels per stage unit.
  get scale(): number {
    return this.pxHeight / STAGE_HEIGHT;
  }

  setSize(pxWidth: number, pxHeight: number): void {
    const w = Math.max(1, Math.round(pxWidth));
    const h = Math.max(1, Math.round(pxHeight));
    if (w === this.pxWidth && h === this.pxHeight) return;
    this.pxWidth = w;
    this.pxHeight = h;
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    // Text is drawn for a scale - a new size needs it drawn again.
    this.dropText();
    this.prepared = [];
  }

  private mesh(material: THREE.ShaderMaterial, geometry: THREE.BufferGeometry = this.quad): Mesh {
    const m = new THREE.Mesh(geometry, material);
    m.matrixAutoUpdate = false;
    m.frustumCulled = false;
    m.visible = false;
    this.scene.add(m);
    return m;
  }

  private glyphBatch(capacity: number, prev?: GlyphBatch): GlyphBatch {
    const sets: GlyphBuffers[] = Array.from({ length: GLYPH_BUFFERING }, () => {
      const geometry = new THREE.InstancedBufferGeometry();
      // Copies of the quad's corners, never the quad's own attributes: disposing a geometry frees the
      // GPU buffers of every attribute on it, and a shared one would take the quad every other mesh
      // draws with down too (text vanished in the scene after a morph until this was found).
      geometry.index = this.quad.index!.clone();
      geometry.setAttribute("position", this.quad.getAttribute("position").clone());
      geometry.setAttribute("uv", this.quad.getAttribute("uv").clone());
      const attrs = GLYPH_ATTRS.map(([name, n]) => {
        const a = new THREE.InstancedBufferAttribute(new Float32Array(capacity * n), n).setUsage(THREE.DynamicDrawUsage);
        geometry.setAttribute(name, a);
        return a;
      });
      geometry.instanceCount = 0;
      return { geometry, attrs, versions: GLYPH_ATTRS.map(() => -1) };
    });
    const mesh = prev?.mesh ?? this.mesh(glyphMaterial(), sets[0].geometry);
    if (prev) for (const set of prev.sets) set.geometry.dispose();
    mesh.geometry = sets[0].geometry;
    return { mesh, capacity, sets, turn: 0, staging: GLYPH_ATTRS.map(([, n]) => new Float32Array(capacity * n)), versions: GLYPH_ATTRS.map(() => 0) };
  }

  // Sends this frame's letters (already in `staging`) to the next idle buffer set, uploading only
  // what changed since that set was last used.
  private commitGlyphs(b: GlyphBatch, count: number): void {
    b.turn = (b.turn + 1) % b.sets.length;
    const set = b.sets[b.turn];
    set.attrs.forEach((a, i) => {
      if (set.versions[i] === b.versions[i]) return;
      const n = a.itemSize;
      (a.array as Float32Array).set(b.staging[i].subarray(0, count * n));
      a.clearUpdateRanges();
      a.addUpdateRange(0, count * n);
      a.needsUpdate = true;
      set.versions[i] = b.versions[i];
    });
    set.geometry.instanceCount = count;
    b.mesh.geometry = set.geometry;
  }

  private gfxFor(id: string): ElementGfx {
    let g = this.gfx.get(id);
    if (!g) {
      g = { box: null, text: null, rasters: new Map(), live: null, glyphs: null };
      this.gfx.set(id, g);
    }
    return g;
  }

  private layoutFor(element: StageElement, text: string, wrapWidth: number, weights?: StageWeightRun[]): MeasuredText {
    // The look is part of it: a new size, font or spacing lays the same words out afresh.
    const key = `${element.id}\u0000${JSON.stringify(element.textLook ?? null)}\u0000${wrapWidth}\u0000${weights?.length ? JSON.stringify(weights) : ""}\u0000${text}`;
    let m = this.layoutCache.get(key);
    if (!m) {
      if (this.layoutCache.size > 4000) this.layoutCache.clear();
      m = canvasStageMeasure.text(element, text, wrapWidth, weights);
      this.layoutCache.set(key, m);
    }
    return m;
  }

  private atlasKey(element: StageElement): string {
    const look = lookOf(element);
    return `${stageFont(look, look.fontSize * this.scale)}\u0000${look.lineHeight ?? ""}\u0000${atlasMargin(element)}`;
  }

  // One colour is tinted at draw time, so it isn't part of the key; with runs the base colour is drawn in.
  // The look is part of the key, so resizing or restyling a text redraws it.
  private rasterKey = (element: StageElement, text: string, runs: StageColorRun[] | undefined, weights: StageWeightRun[] | undefined, wrapWidth: number, color: string | undefined) =>
    `${JSON.stringify(element.textLook ?? null)}\u0000${text}\u0000${wrapWidth}\u0000${JSON.stringify(runs ?? null)}\u0000${JSON.stringify(weights ?? null)}\u0000${runs?.length ? color : ""}`;

  private drawRaster(element: StageElement, text: string, runs: StageColorRun[] | undefined, weights: StageWeightRun[] | undefined, wrapWidth: number, color: string, into?: Raster): Raster {
    this.stats.rasters++;
    const layout = this.layoutFor(element, text, wrapWidth, weights);
    const tinted = !runs || runs.length === 0;
    const before = into ? [into.canvas.width, into.canvas.height] : null;
    const r = rasterStageText(element, layout, tinted ? "#ffffff" : color, runs, this.scale, rasterMargin(element), into?.canvas);
    if (into && before && before[0] === r.canvas.width && before[1] === r.canvas.height) {
      into.texture.needsUpdate = true;
      into.layout = layout;
      into.tinted = tinted;
      return into;
    }
    // A new size needs a new texture (GPU storage is fixed once made).
    into?.texture.dispose();
    const texture = canvasTexture(r.canvas);
    this.renderer.initTexture(texture);
    return { layout, canvas: r.canvas, texture, tinted };
  }

  // Lays out and draws every text state the scene reaches, and builds its atlases - before it plays.
  prepare(compiled: CompiledStage): void {
    this.prepareAll([compiled]);
  }

  // The same for several scenes at once (the one playing and the ones about to): resources are kept
  // for all of them and let go for everything else - GPU memory is shared with the whole machine on
  // most laptops, and a 4K text texture is tens of megabytes. Unchanged text keeps its texture
  // through an edit; only what changed is drawn again.
  prepareAll(list: CompiledStage[]): void {
    if (list.length === this.prepared.length && list.every((c, i) => c === this.prepared[i])) return;
    this.prepared = list;
    const byId = new Map(list.flatMap((c) => c.scene.elements.map((e) => [e.id, e] as const)));
    for (const [id, g] of this.gfx) {
      if (byId.has(id)) continue;
      this.disposeGfx(g);
      this.gfx.delete(id);
    }
    const wanted = new Map<string, { element: StageElement; graphemes: Set<string> }>();
    const glyphSetsOf = new Map<CompiledStage, Map<string, { graphemes: Set<string>; count: number }>>();
    for (const compiled of list) glyphSetsOf.set(compiled, this.prepareOne(compiled, byId, wanted));
    for (const [key, { element, graphemes }] of wanted) this.atlasFor(key, element, graphemes);
    for (const [key, a] of this.atlases) {
      if (wanted.has(key)) continue;
      a.texture.dispose();
      this.atlases.delete(key);
    }
    for (const compiled of list) {
      this.warmUp(compiled, glyphSetsOf.get(compiled)!);
      // And one real frame, so the drawing code itself is warm before the first one anyone sees.
      this.draw(compiled, 0);
    }
    this.renderer.clear();
  }

  // One scene's text states drawn and its atlas cells gathered into `wanted`; returns its glyph sets.
  private prepareOne(compiled: CompiledStage, byId: Map<string, StageElement>, wanted: Map<string, { element: StageElement; graphemes: Set<string> }>) {
    for (const [id, states] of stageTextStates(compiled)) {
      const element = byId.get(id);
      if (!element) continue;
      const g = this.gfxFor(id);
      const keep = new Set<string>();
      for (const st of states) {
        const wrap = st.wrapWidth ?? element.props.width;
        const key = this.rasterKey(element, st.text, st.colorRuns, st.weightRuns, wrap, st.color);
        keep.add(key);
        if (!g.rasters.has(key)) g.rasters.set(key, this.drawRaster(element, st.text, st.colorRuns, st.weightRuns, wrap, st.color ?? "#000000"));
      }
      for (const [key, r] of g.rasters) {
        if (keep.has(key)) continue;
        r.texture.dispose();
        g.rasters.delete(key);
      }
    }
    const glyphSets = stageGlyphSets(compiled);
    // A text showing live values is drawn from the atlas too - every character its values can show.
    for (const e of compiled.scene.elements) {
      if (e.kind !== "text" && e.kind !== "shape") continue;
      const templates = [e.props.text, ...compiled.scene.beats.map((b) => b.changes[e.id]?.text)].filter((t): t is string => !!t && hasTemplate(t, compiled.channels));
      if (!templates.length) continue;
      const entry = glyphSets.get(e.id) ?? { graphemes: new Set<string>(), count: 0 };
      const weights = [e.props.weightRuns, ...compiled.scene.beats.map((b) => b.changes[e.id]?.weightRuns)].flatMap((runs) => runs ?? []).map((r) => r.weight);
      for (const t of templates) for (const ch of liveCharset(t)) for (const w of [undefined, ...weights]) entry.graphemes.add(atlasCellKey(ch, w));
      // A live value's letters: its typed words plus room for any value a format can produce.
      entry.count = Math.max(entry.count, ...templates.map((t) => t.length + 24));
      glyphSets.set(e.id, entry);
    }
    for (const [id, { graphemes: set }] of glyphSets) {
      const element = byId.get(id);
      if (!element) continue;
      const key = this.atlasKey(element);
      const entry = wanted.get(key) ?? { element, graphemes: new Set<string>() };
      for (const gph of set) entry.graphemes.add(gph);
      wanted.set(key, entry);
    }
    return glyphSets;
  }

  // Shifts element `id` (and everything inside it) by (dx, dy) stage units when drawn, and resizes or
  // turns it by (dw, dh, dr); null clears it.
  setOffset(id: string, offset: StageOffset | null): void {
    if (offset) this.offsets.set(id, offset);
    else this.offsets.delete(id);
  }

  // Nothing on the canvas.
  clear(): void {
    this.renderer.clear();
  }

  // Every mesh the scene will draw made now, its textures and buffers bound, and drawn once at zero
  // opacity - so the GPU driver's lazy setup (texture residency, buffer allocation, binding a
  // program to a new material) happens while the scene loads, never on a frame mid-playback.
  private warmUp(compiled: CompiledStage, glyphSets: Map<string, { graphemes: Set<string>; count: number }>): void {
    const shown: Mesh[] = [];
    const show = (m: Mesh) => {
      m.visible = true;
      shown.push(m);
    };
    for (const e of compiled.scene.elements) {
      if (e.kind === "stack") continue;
      const g = this.gfxFor(e.id);
      if (e.kind === "shape" || e.kind === "image" || e.textLook?.backgroundColor || e.icon?.frame) {
        g.box ??= this.mesh(boxMaterial());
        g.box.material.uniforms.opacity.value = 0;
        const picture = e.kind === "image" ? this.pictureTexture(e.image?.src) : null;
        g.box.material.uniforms.map.value = picture?.texture ?? null;
        g.box.material.uniforms.useMap.value = picture ? 1 : 0;
        show(g.box);
      }
      if (e.kind === "icon") {
        this.iconRaster(e, g);
        g.text ??= this.mesh(rasterMaterial());
        g.text.material.uniforms.map.value = g.icon!.texture;
        g.text.material.uniforms.opacity.value = 0;
        show(g.text);
      }
      if (e.kind === "connector") {
        g.line ??= this.mesh(lineMaterial());
        g.line.material.uniforms.opacity.value = 0;
        show(g.line);
      }
      if (e.kind !== "text" && e.kind !== "shape") continue;
      const first = g.rasters.values().next().value as Raster | undefined;
      if (first) {
        g.text ??= this.mesh(rasterMaterial());
        g.text.material.uniforms.map.value = first.texture;
        g.text.material.uniforms.opacity.value = 0;
        show(g.text);
      }
      const set = glyphSets.get(e.id);
      if (set) {
        if (!g.glyphs || g.glyphs.capacity < set.count) g.glyphs = this.glyphBatch(Math.max(16, set.count), g.glyphs ?? undefined);
        const shared = this.atlases.get(this.atlasKey(e));
        g.glyphs.mesh.material.uniforms.map.value = shared?.texture ?? null;
        g.glyphs.mesh.material.uniforms.opacity.value = 0;
        // Every buffer set allocated on the GPU and drawn once, now.
        for (let i = 0; i < g.glyphs.sets.length; i++) {
          g.glyphs.versions = g.glyphs.versions.map((v) => v + 1);
          this.commitGlyphs(g.glyphs, 1);
          g.glyphs.mesh.visible = true;
          this.renderer.render(this.scene, this.camera);
        }
        show(g.glyphs.mesh);
      }
    }
    if (!shown.length) return;
    this.renderer.render(this.scene, this.camera);
    for (const m of shown) m.visible = false;
  }

  private atlasFor(key: string, element: StageElement, graphemes: Iterable<string>): SharedAtlas {
    const prev = this.atlases.get(key);
    const atlas = glyphAtlas(lookOf(element), graphemes, this.scale, atlasMargin(element), prev?.atlas);
    if (prev && prev.atlas === atlas) return prev;
    this.stats.atlases++;
    prev?.texture.dispose();
    const texture = canvasTexture(atlas.canvas);
    this.renderer.initTexture(texture);
    const shared = { atlas, texture };
    this.atlases.set(key, shared);
    return shared;
  }

  // A dashed/dotted outline or GPU animated border (beam, trace, spin, pulse): uploads the perimeter
  // polyline in row 2 of vertTex so edgeParam(p) measures exact arc length around any of the 26 forms.
  private setDash(u: Record<string, THREE.IUniform>, form: ShapeForm, s: SampledElement, element: StageElement, stroke: NonNullable<StageElement["shape"]>["stroke"] | undefined, radiusPx: number, t: number): void {
    const d = stroke?.dash;
    const anim = stroke?.anim;
    const hasAnim = Boolean(stroke && anim && anim.kind !== "none");
    const dash = u.dash.value as THREE.Vector4;
    const bAnim = u.borderAnim.value as THREE.Vector4;
    const bCol = u.borderAnimColor.value as THREE.Vector4;

    if (!stroke || (!d && !hasAnim)) {
      dash.set(0, 0, 0, 0);
      bAnim.set(0, 0, 0, 0);
      return;
    }

    const scale = this.scale;
    const w = s.width * scale;
    const h = s.height * scale;

    if (d) {
      // Dots sit a dot apart by default; dashes as given.
      const len = d.style === "dot" ? stroke.width * scale : Math.max(0.5, d.length * scale);
      dash.set(d.style === "dot" ? 2 : 1, len, Math.max(0.5, d.gap * scale), -(d.flow ?? 0) * t * scale);
    } else {
      dash.set(0, 0, 0, 0);
    }

    if (hasAnim && anim) {
      const spd = Math.max(0.15, anim.speed ?? (anim.kind === "trace" ? 1.2 : 0.85));
      const rev = Boolean(anim.reverse);
      const fallbackAccent = anim.kind === "spin" ? "#38bdf8" : "#ffffff";
      setRgba(bCol, undefined, anim.color2 ?? fallbackAccent);
      if (anim.kind === "beam") {
        const raw = (t * spd) % 1;
        const phase = rev ? (1 - raw) % 1 : raw;
        const lenFrac = Math.max(0.08, Math.min(0.88, anim.length ?? 0.34));
        const trackA = Math.max(0, Math.min(0.65, anim.trackOpacity ?? 0.18));
        bAnim.set(1, phase, rev ? -lenFrac : lenFrac, trackA);
      } else if (anim.kind === "trace") {
        const age = Math.max(0, s.segmentAge ?? t);
        const dur = 1 / spd;
        const uNorm = Math.max(0, Math.min(1, age / dur));
        // Crisp easeOutCubic draw-on
        const eased = 1 - Math.pow(1 - uNorm, 3);
        bAnim.set(2, eased, rev ? 1 : 0, 0);
      } else if (anim.kind === "spin") {
        const raw = (t * spd) % 1;
        bAnim.set(3, rev ? -raw : raw, 0, 0);
      } else if (anim.kind === "pulse") {
        const pk = 0.5 + 0.5 * Math.sin(t * spd * Math.PI * 2);
        bAnim.set(4, pk, 0, 0);
      } else {
        bAnim.set(0, 0, 0, 0);
      }
    } else {
      bAnim.set(0, 0, 0, 0);
    }

    // Pulse does not need perimeter arc-length table unless dashed; beam/trace/spin/dash all use edgeParam(p).
    const needsPerim = Boolean(d || (hasAnim && anim && anim.kind !== "pulse"));
    if (!needsPerim) return;

    const kind = FORM_KIND[form] ?? 0;
    const tex = u.vertTex.value as THREE.DataTexture & { userData: { dashKey?: string; dashCount?: number; dashPerim?: number } };
    const inner = s.inner ?? FORM_INFO[form]?.inner?.default ?? 0;
    const key = `${form}|${w.toFixed(1)}|${h.toFixed(1)}|${s.sides ?? 0}|${inner.toFixed(3)}|${radiusPx.toFixed(1)}`;
    if (tex.userData.dashKey !== key) {
      let pts: [number, number][] = [];
      if (kind === 0) {
        const r = Math.max(0, Math.min(radiusPx, w / 2, h / 2));
        const corner = (cx: number, cy: number, a0: number) => {
          const steps = r > 0.5 ? 8 : 0;
          if (!steps) return void pts.push([cx, cy]);
          for (let i = 0; i <= steps; i++) {
            const a = a0 + (i / steps) * (Math.PI / 2);
            pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
          }
        };
        corner(-w / 2 + r, -h / 2 + r, Math.PI);
        corner(w / 2 - r, -h / 2 + r, -Math.PI / 2);
        corner(w / 2 - r, h / 2 - r, 0);
        corner(-w / 2 + r, h / 2 - r, Math.PI / 2);
      } else if (kind === 1) {
        for (let i = 0; i < MAX_VERTS; i++) {
          const a = -Math.PI / 2 + (i / MAX_VERTS) * Math.PI * 2;
          pts.push([(Math.cos(a) * w) / 2, (Math.sin(a) * h) / 2]);
        }
      } else if (kind === 2) {
        pts = formOutline(form, w, h, s.sides ?? 0, inner, { flipX: element.shape?.flipX, flipY: element.shape?.flipY, tail: element.shape?.tail, round: radiusPx }) ?? [];
      }
      const data = tex.image.data as Float32Array;
      const n = Math.min(MAX_VERTS, pts.length);
      let along = 0;
      for (let i = 0; i < n; i++) {
        const o = (2 * MAX_VERTS + i) * 4;
        data[o] = pts[i][0];
        data[o + 1] = pts[i][1];
        data[o + 2] = along;
        const [nx, ny] = pts[(i + 1) % n];
        along += Math.hypot(nx - pts[i][0], ny - pts[i][1]);
      }
      tex.needsUpdate = true;
      tex.userData.dashKey = key;
      tex.userData.dashCount = n;
      // Rings and pies are measured round their circle.
      tex.userData.dashPerim = n ? along : Math.PI * Math.min(w, h);
    }
    u.countD.value = tex.userData.dashCount ?? 0;
    u.perim.value = Math.max(1, tex.userData.dashPerim ?? 1);
  }

  // A box's form into side A or B of its shader: the GPU kind, and for an outline its points at the
  // box's size in pixels (rounded by insetting), or a ring's/pie's inner ratio, sweep and start.
  private setForm(u: Record<string, THREE.IUniform>, side: "A" | "B", form: ShapeForm, s: SampledElement, element: StageElement, radiusPx: number): void {
    const kind = FORM_KIND[form] ?? 0;
    const scale = this.scale;
    const w = s.width * scale;
    const h = s.height * scale;
    const params = u[`params${side}`].value as THREE.Vector4;
    const inner = s.inner ?? FORM_INFO[form]?.inner?.default ?? 0;
    params.set(radiusPx, inner, (Math.max(0, Math.min(360, s.sweep ?? 360)) * Math.PI) / 180, ((element.shape?.start ?? 0) * Math.PI) / 180);
    u[`caps${side}`].value = (element.shape?.caps ?? "round") === "round" ? 1 : 0;
    u[`form${side}`].value = kind;
    if (side === "A") u.radius.value = kind === 0 ? radiusPx : 0;
    if (kind !== 2) {
      u[`count${side}`].value = 0;
      return;
    }
    // The outline is worked out and uploaded only when something about it changed - a still shape
    // costs nothing per frame.
    const sh = element.shape;
    const key = `${form}|${w.toFixed(2)}|${h.toFixed(2)}|${s.sides ?? 0}|${inner.toFixed(4)}|${radiusPx.toFixed(2)}|${sh?.flipX ? 1 : 0}${sh?.flipY ? 1 : 0}|${sh?.tail ?? ""}`;
    const tex = u.vertTex.value as THREE.DataTexture & { userData: { keys?: string[]; counts?: number[]; radii?: number[] } };
    const row = side === "A" ? 0 : 1;
    const cache = (tex.userData.keys ??= ["", ""]);
    const counts = (tex.userData.counts ??= [0, 0]);
    const radii = (tex.userData.radii ??= [0, 0]);
    if (cache[row] !== key) {
      // A bubble carries its rounding in its points; a heart's many points are softened a touch.
      const baked = form === "bubble";
      if (form === "heart") radiusPx = Math.max(radiusPx, Math.min(w, h) * 0.03);
      const outline = formOutline(form, w, h, s.sides ?? 0, inner, { flipX: sh?.flipX, flipY: sh?.flipY, tail: sh?.tail, round: radiusPx }) ?? [];
      const { pts, r } = baked ? { pts: outline, r: 0 } : insetOutline(outline, Math.min(radiusPx, Math.min(w, h) * 0.5));
      const data = tex.image.data as Float32Array;
      const n = Math.min(MAX_VERTS, pts.length);
      for (let i = 0; i < n; i++) {
        data[(row * MAX_VERTS + i) * 4] = pts[i][0];
        data[(row * MAX_VERTS + i) * 4 + 1] = pts[i][1];
      }
      tex.needsUpdate = true;
      cache[row] = key;
      counts[row] = n;
      radii[row] = r;
    }
    u[`count${side}`].value = counts[row];
    if (side === "A") u.radius.value = radii[row];
    else params.x = radii[row];
  }

  // The element's transform: box-relative stage units -> stage.
  private elementMatrix(s: SampledElement): THREE.Matrix4 {
    const ax = s.anchorX * s.width;
    const ay = s.anchorY * s.height;
    this.m4.makeTranslation(s.x + ax, s.y + ay, s.z || 0);
    if (s.rotateY) this.m4.multiply(this.tmp.makeRotationY((s.rotateY * Math.PI) / 180));
    if (s.rotateX) this.m4.multiply(this.tmp.makeRotationX((s.rotateX * Math.PI) / 180));
    if (s.rotation) this.m4.multiply(this.tmp.makeRotationZ((s.rotation * Math.PI) / 180));
    if (s.scale !== 1) this.m4.multiply(this.tmp.makeScale(s.scale, s.scale, 1));
    return this.m4.multiply(this.tmp.makeTranslation(-ax, -ay, 0));
  }

  // A unit quad at (x, y, w, h) in the element's box.
  private place(mesh: Mesh, s: SampledElement, x: number, y: number, w: number, h: number, order: number): void {
    this.elementMatrix(s).multiply(this.tmp.makeTranslation(x + w / 2, y + h / 2, 0)).multiply(this.tmp.makeScale(w, h, 1));
    mesh.matrix.copy(this.m4);
    mesh.matrixWorldNeedsUpdate = true;
    mesh.renderOrder = order;
    mesh.visible = true;
  }

  // Lazy-allocated dual render targets for Cinetic GPU beat transitions (0 cost when unused).
  private rtPrev: THREE.WebGLRenderTarget | null = null;
  private rtCurr: THREE.WebGLRenderTarget | null = null;
  private transitionScene: THREE.Scene | null = null;
  private transitionCamera: THREE.OrthographicCamera | null = null;
  private transitionQuad: Mesh | null = null;

  private ensureTransitionTargets(): void {
    const w = this.pxWidth;
    const h = this.pxHeight;
    if (!this.rtPrev || this.rtPrev.width !== w || this.rtPrev.height !== h) {
      this.rtPrev?.dispose();
      this.rtCurr?.dispose();
      const opts: THREE.RenderTargetOptions = {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        format: THREE.RGBAFormat,
        depthBuffer: false,
        stencilBuffer: false,
      };
      this.rtPrev = new THREE.WebGLRenderTarget(w, h, opts);
      this.rtCurr = new THREE.WebGLRenderTarget(w, h, opts);
    }
    if (!this.transitionScene) {
      this.transitionScene = new THREE.Scene();
      this.transitionCamera = new THREE.OrthographicCamera(-0.5, 0.5, 0.5, -0.5, -1, 1);
      this.transitionQuad = new THREE.Mesh(this.quad, transitionMaterial());
      this.transitionQuad.frustumCulled = false;
      this.transitionScene.add(this.transitionQuad);
    }
  }

  // The scene at `t` seconds into it - over what's already on the canvas when `clear` is false (the
  // scenes after the first where two overlap). A scene not prepared yet joins the prepared set,
  // replacing an earlier version of itself.
  render(compiled: CompiledStage, t: number, clear = true): void {
    if (!this.prepared.includes(compiled)) this.prepareAll([...this.prepared.filter((c) => c.scene.id !== compiled.scene.id), compiled]);
    const tr = clear ? sampleStageTransition(compiled, t) : null;
    if (tr && tr.progress > 0.001 && tr.progress < 0.999) {
      this.ensureTransitionTargets();
      this.renderer.autoClear = true;
      // 1. Outgoing beat snapshot into rtPrev
      this.renderer.setRenderTarget(this.rtPrev);
      this.draw(compiled, tr.prevTime);
      // 2. Live incoming beat frame into rtCurr
      this.renderer.setRenderTarget(this.rtCurr);
      this.draw(compiled, t);
      // 3. Composite rtPrev -> rtCurr onto main canvas via Cinetic transition shader
      this.renderer.setRenderTarget(null);
      const u = this.transitionQuad!.material.uniforms;
      u.texA.value = this.rtPrev!.texture;
      u.texB.value = this.rtCurr!.texture;
      u.res.value.set(this.pxWidth, this.pxHeight);
      u.progress.value = tr.progress;
      u.kind.value =
        tr.spec.kind === "seam"
          ? 1
          : tr.spec.kind === "halftone"
            ? 2
            : tr.spec.kind === "bands"
              ? 3
              : tr.spec.kind === "coarseCut"
                ? 4
                : 5;
      u.axis.value = tr.spec.axis === "y" ? 1 : 0;
      u.density.value =
        tr.spec.density ??
        (tr.spec.kind === "bands" ? 6 : tr.spec.kind === "halftone" ? 22 : tr.spec.kind === "coarseCut" ? 38 : 14);
      setRgba(u.accentColor.value, undefined, tr.spec.accentColor ?? "#3b82f6");
      this.renderer.render(this.transitionScene!, this.transitionCamera!);
      return;
    }
    this.renderer.setRenderTarget(null);
    this.renderer.autoClear = clear;
    this.draw(compiled, t);
    this.renderer.autoClear = true;
  }

  private draw(compiled: CompiledStage, t: number): void {
    const scene = compiled.scene;
    const scale = this.scale;
    const cam = sampleStageCamera(compiled, t);
    const halfW = scene.width / (2 * cam.zoom);
    const halfH = STAGE_HEIGHT / (2 * cam.zoom);
    const camX = scene.width / 2 + cam.panX;
    const camY = STAGE_HEIGHT / 2 + cam.panY;
    const camRotZ = -(cam.tilt * Math.PI) / 180;
    this.camera.left = -halfW;
    this.camera.right = halfW;
    this.camera.top = -halfH;
    this.camera.bottom = halfH;
    this.camera.position.set(camX, camY, 0);
    this.camera.rotation.set(0, 0, camRotZ);
    this.camera.updateMatrixWorld();
    this.camera.updateProjectionMatrix();
    // Perspective about the stage's centre: w = 1 - z/D, with z kept out of clipping. Everything at
    // z = 0 and untilted - nearly always - projects exactly as the orthographic camera alone would.
    const pm = this.camera.projectionMatrix.elements;
    pm[2] = pm[6] = pm[10] = pm[14] = 0;
    pm[11] = -1 / Math.max(100, scene.perspective ?? 2000);
    this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();

    let order = 0;
    const activeBg = sampleStageBackground(compiled, t).background;
    if (activeBg.kind === "color" || activeBg.kind === "gradient") {
      const u = this.background.material.uniforms;
      if (activeBg.kind === "color") {
        setRgba(u.color.value, undefined, activeBg.color);
        u.useGrad.value = 0;
        u.gradType.value = 0;
        u.gradDir.value.set(1, 0);
      } else {
        setRgba(u.color.value, undefined, activeBg.from);
        setRgba(u.color2.value, undefined, activeBg.to);
        u.useGrad.value = 1;
        const motion = Math.max(0, Math.min(1, activeBg.motion ?? 0));
        if (activeBg.radial) {
          u.gradType.value = 1;
          const pulse = motion > 0 ? 1 + Math.sin(t * (1.2 + motion * 2.4)) * 0.22 * motion : 1;
          u.gradDir.value.set(pulse, 0);
        } else {
          u.gradType.value = 0;
          const deg = (activeBg.angle ?? 135) + (motion > 0 ? t * motion * 36 : 0);
          const a = (deg * Math.PI) / 180;
          u.gradDir.value.set(Math.sin(a), -Math.cos(a));
        }
      }
      const pat = activeBg.pattern ?? "none";
      const light = isLightStageBackground(activeBg);
      const patKind = pat === "dots" ? 1 : pat === "grid" ? 2 : pat === "scanlines" ? 3 : pat === "aurora" ? 4 : 0;
      const defaultSpacing = pat === "dots" ? 42 : pat === "scanlines" ? 36 : 56;
      const patSpacing = Math.max(12, Math.min(200, activeBg.patternSize ?? defaultSpacing)) * scale;
      const defaultAlpha =
        pat === "dots"
          ? light ? 0.16 : 0.18
          : pat === "scanlines"
            ? light ? 0.08 : 0.22
            : pat === "aurora"
              ? 0.26
              : light ? 0.09 : 0.1;
      const patAlpha = Math.max(0, Math.min(1, activeBg.patternOpacity ?? defaultAlpha));
      const patDrift = (activeBg.patternDrift ?? (pat === "scanlines" ? 16 : 0)) * t * scale;
      u.bgPattern.value.set(patKind, patSpacing, patAlpha, patDrift);
      if (activeBg.patternColor) {
        setRgba(u.bgPatternColor.value, undefined, activeBg.patternColor);
      } else if (pat === "aurora") {
        u.bgPatternColor.value.set(0.22, 0.52, 0.98, 1);
      } else {
        const inkV = light ? 0.07 : pat === "scanlines" ? 0.0 : 1;
        u.bgPatternColor.value.set(inkV, inkV, inkV, 1);
      }
      u.bgEffects.value.set(
        Math.max(0, Math.min(1, activeBg.vignette ?? 0)),
        Math.max(0, Math.min(1, activeBg.glow ?? 0)),
        Math.max(0, Math.min(1, activeBg.grain ?? 0)),
        t
      );
      u.sheen.value.set(0, 0, 0, 0);
      u.chromatic.value = 0;
      u.size.value.set(scene.width * scale, STAGE_HEIGHT * scale);
      u.margin.value = 0;
      u.radius.value = 0;
      u.blurPx.value = 0;
      u.strokePx.value = 0;
      u.opacity.value = 1;
      // Aligned to the active camera frustum so zooming out, panning, or tilting never shows black borders.
      this.background.matrix
        .makeTranslation(camX, camY, 0)
        .multiply(this.tmp.makeRotationZ(camRotZ))
        .multiply(this.tmp.makeScale(halfW * 2, halfH * 2, 1));
      this.background.matrixWorldNeedsUpdate = true;
      this.background.renderOrder = order++;
      this.background.visible = true;
    } else this.background.visible = false;

    const byId = new Map(scene.elements.map((e) => [e.id, e]));
    // Dragged elements' shifts, passed down to everything inside them.
    const shiftOf = (id: string): StageOffset | null => {
      for (let e = byId.get(id); e; e = e.parent ? byId.get(e.parent) : undefined) {
        const o = this.offsets.get(e.id);
        if (o) return o;
      }
      return null;
    };
    const drawn = new Set<string>();
    const samples = sampleStage(compiled, t).map((sampled) => {
      const shift = this.offsets.size ? shiftOf(sampled.id) : null;
      if (!shift) return sampled;
      const own = this.offsets.get(sampled.id) === shift;
      return {
        ...sampled,
        x: sampled.x + shift.dx,
        y: sampled.y + shift.dy,
        ...(own && (shift.dw || shift.dh || shift.dr) ? { width: Math.max(1, sampled.width + (shift.dw ?? 0)), height: Math.max(1, sampled.height + (shift.dh ?? 0)), rotation: sampled.rotation + (shift.dr ?? 0) } : {}),
      };
    });
    // Where every element is now - connectors run between them.
    const boxes = new Map(samples.map((x) => [x.id, x]));
    const mbStrength = Math.max(0, Math.min(1, scene.motionBlur ?? 0));
    const rackFocus = sampleStageRackFocus(compiled, t);
    for (const s of samples) {
      const element = byId.get(s.id);
      if (!element) continue;
      drawn.add(s.id);
      const g = this.gfxFor(s.id);
      // Cinetic Rack Focus: adds shallow DoF blur to elements outside the focal subject
      const inFocus =
        !rackFocus.targetId ||
        rackFocus.blur <= 0.05 ||
        s.id === rackFocus.targetId ||
        element.parent === rackFocus.targetId;
      const blurPx = (s.blur + (inFocus ? 0 : rackFocus.blur)) * scale;
      // Directional optical motion blur vector in local element pixels (180deg shutter @ 0.5)
      let velLocalX = 0;
      let velLocalY = 0;
      if (mbStrength > 0.005 && (Math.abs(s.vx) > 2 || Math.abs(s.vy) > 2)) {
        const rawX = s.vx * scale * (mbStrength / 48);
        const rawY = s.vy * scale * (mbStrength / 48);
        const mag = Math.hypot(rawX, rawY);
        const clamped = Math.min(48, mag);
        const ratio = mag > 1e-4 ? clamped / mag : 0;
        const sx = rawX * ratio;
        const sy = rawY * ratio;
        if (s.rotation) {
          const rad = (-s.rotation * Math.PI) / 180;
          const ca = Math.cos(rad);
          const sa = Math.sin(rad);
          velLocalX = sx * ca - sy * sa;
          velLocalY = sx * sa + sy * ca;
        } else {
          velLocalX = sx;
          velLocalY = sy;
        }
      }
      const velMagPx = Math.hypot(velLocalX, velLocalY);
      const look = element.textLook;
      const frame = element.kind === "icon" ? element.icon?.frame : undefined;
      // Shapes and pictures share the box's corners, outline, gradient and shadow.
      const boxed = element.kind === "shape" || element.kind === "image";
      const boxColor = element.kind === "shape" ? s.color : element.kind === "image" ? s.color ?? "#0000" : element.kind === "text" ? look?.backgroundColor : frame ? frame.fill ?? "#0000" : undefined;
      if (boxColor) {
        g.box ??= this.mesh(boxMaterial());
        const radius = boxed
          ? element.shape?.radius ?? 0
          : frame
            ? frame.radius
            : look?.cornerStyle === "pill"
              ? Math.min(s.width, s.height) / 2
              : look?.cornerStyle === "rounded"
                ? look.cornerRadius ?? Math.min(Math.min(s.width, s.height) * 0.22, Math.max(24, (look.fontSize ?? 40) * 0.65))
                : look?.cornerStyle === "square"
                  ? 0
                  : look?.cornerRadius ?? 0;
        const shadow = boxed ? element.shape?.shadow : element.kind === "text" ? look?.boxShadow : undefined;
        const gradient = boxed ? element.shape?.gradient : element.kind === "text" ? look?.boxGradient : undefined;
        const stroke = boxed ? element.shape?.stroke : element.kind === "text" ? look?.boxStroke : undefined;
        // An outline on or outside the edge reaches past the box.
        const strokeOut = stroke ? (stroke.align === "outside" ? stroke.width : stroke.align === "center" ? stroke.width / 2 : 0) : 0;
        // Room for the blur, directional motion trail, outline, and for the shadow's offset and three sigma of it.
        const shadowReach = shadow ? Math.max(Math.abs(shadow.x ?? 0), Math.abs(shadow.y ?? 0)) + shadow.blur * 1.5 : 0;
        const marginStage = Math.ceil(blurPx * 3 + velMagPx * 0.65 + 2 + (shadowReach + strokeOut) * scale) / scale;
        const u = g.box.material.uniforms;
        u.strokeOut.value = strokeOut * scale;
        u.useGrad.value = gradient ? 1 : 0;
        u.gradType.value = gradient?.type === "radial" ? 1 : 0;
        // Its form, and mid-morph the form it's leaving.
        const shapeRadius = boxed && s.radius !== undefined ? s.radius : radius;
        this.setForm(u, "A", boxed ? s.form ?? "rect" : "rect", s, element, shapeRadius * scale);
        if (boxed && s.morphShape && s.morph !== undefined && s.morph < 1) {
          this.setForm(u, "B", s.morphShape.form, { ...s, sides: s.morphShape.sides }, element, shapeRadius * scale);
          const m = Math.max(0, Math.min(1, s.morph));
          u.shapeMix.value = m * m * (3 - 2 * m);
        } else u.shapeMix.value = 1;
        if (gradient) {
          setRgba(u.color2.value, undefined, gradient.to);
          if (gradient.type === "radial") {
            u.gradDir.value.set(1, 0);
          } else {
            const a = ((gradient.angle ?? 180) * Math.PI) / 180;
            // CSS angles: 0deg points up, 90deg right (y down here).
            u.gradDir.value.set(Math.sin(a), -Math.cos(a));
          }
        }
        setRgba(u.shadowColor.value, undefined, shadow?.color);
        if (shadow) {
          u.shadowOffset.value.set((shadow.x ?? 0) * scale, (shadow.y ?? 0) * scale);
          // CSS blur radius is two sigma.
          u.shadowSigma.value = (shadow.blur / 2) * scale;
        }
        setRgba(u.color.value, boxed && s.color ? s.rgba : undefined, boxColor);
        const picSrc = element.kind === "image" ? s.screenSrc ?? element.image?.src : undefined;
        const picture = element.kind === "image" ? this.pictureTexture(picSrc) : null;
        u.useMap.value = picture ? 1 : 0;
        if (picture) {
          u.map.value = picture.texture;
          // cover crops the picture's long side to the box; contain shows all of it.
          const boxAspect = s.width / Math.max(1e-6, s.height);
          const picAspect = picture.width / Math.max(1, picture.height);
          const wider = picAspect > boxAspect;
          const cover = (element.image?.fit ?? "cover") === "cover";
          const k = cover === wider ? boxAspect / picAspect : picAspect / boxAspect;
          if (cover === wider) u.uvScale.value.set(k, 1);
          else u.uvScale.value.set(1, k);
          // Texels per screen pixel, and the blur, choose the mip.
          const texelsPerPx = (picture.width * (cover ? u.uvScale.value.x : 1)) / Math.max(1, s.width * scale);
          u.mapLod.value = Math.max(0, Math.log2(Math.max(1, texelsPerPx * Math.max(1, blurPx * 0.75))));
        }
        const dots = element.kind === "image" && element.image?.reveal === "dots" && !s.wipe;
        // The spring that drives `draw` front-loads its travel; eased back so the dots take their time
        // arriving and the picture resolves at the end, as in the reference (~1.2 s on "gentle").
        u.dotT.value = dots ? Math.pow(s.draw, 2.2) : 1;
        if (dots) {
          u.dotCell.value = (element.image?.dots?.cell ?? 14) * scale;
          const pal = element.image?.dots?.palette ?? DOT_PALETTE;
          for (let i = 0; i < 4; i++) {
            const c = parseStageColor(pal[i % pal.length]) ?? [255, 255, 255, 1];
            u.palette.value[i].set(c[0] / 255, c[1] / 255, c[2] / 255);
          }
        }
        // A framed icon's outline is the icon's own colour, animating with it.
        if (frame) setRgba(u.strokeColor.value, s.rgba, s.color ?? "#111111");
        else setRgba(u.strokeColor.value, undefined, stroke?.color);
        u.strokePx.value = stroke ? stroke.width * scale : frame ? frame.width * scale : 0;
        this.setDash(u, boxed ? s.form ?? "rect" : "rect", s, element, stroke, (boxed && s.radius !== undefined ? s.radius : radius) * scale, t);
        u.size.value.set(s.width * scale, s.height * scale);
        u.margin.value = marginStage * scale;
        u.blurPx.value = blurPx;
        u.opacity.value = s.opacity;
        if (element.sheen?.enabled) {
          const spd = element.sheen.speed ?? 0.38;
          const phase = ((t * spd) % 1.0) * 3.2 - 1.6;
          const ang = ((element.sheen.angle ?? 24) * Math.PI) / 180;
          u.sheen.value.set(1, phase, ang, Math.max(0, Math.min(1, element.sheen.opacity ?? 0.24)));
        } else {
          u.sheen.value.set(0, 0, 0, 0);
        }
        u.chromatic.value = Math.max(0, element.fx?.chromatic ?? 0) * scale;
        u.motionVelPx.value.set(velLocalX, velLocalY);
        applyBlendMode(g.box.material, element.blendMode);
        this.place(g.box, s, -marginStage, -marginStage, s.width + 2 * marginStage, s.height + 2 * marginStage, order++);
      } else if (g.box) g.box.visible = false;

      const hasBoxText = (element.kind === "text" || element.kind === "shape") && Boolean(s.text);
      if (hasBoxText) order = this.drawText(element, s, g, blurPx, order);
      else this.hideText(g);
      if (element.kind === "icon") order = this.drawIcon(element, s, g, blurPx, order);
      else if (g.text && !hasBoxText) g.text.visible = false;
      if (element.kind === "math") order = this.drawEquation(element, s, g, blurPx, order);
      else if (g.math) g.math.mesh.visible = false;
      if (element.kind === "graph") order = this.drawGraphElement(compiled, element, s, g, blurPx, order, t);
      else if (g.graph) g.graph.mesh.visible = false;
      if (element.kind === "path") order = this.drawPathRibbon(element, s, g, blurPx, order, t);
      else if (g.path) g.path.mesh.visible = false;
      if (element.kind === "device") order = this.drawDeviceMockup(element, s, g, blurPx, order, t);
      else if (g.device) g.device.mesh.visible = false;
      if (element.kind === "connector") order = this.drawConnector(element, s, g, boxes, byId, shiftOf, blurPx, t, order);
      else if (g.line) g.line.visible = false;
      if (element.fx?.shockwave && s.segmentAge !== undefined && s.segmentAge >= 0 && s.segmentAge < 0.78) {
        order = this.drawShockwave(element, s, g, order);
      } else if (g.shockwave) {
        g.shockwave.visible = false;
      }
      if (element.fx?.lightSpill?.enabled && s.segmentAge !== undefined && s.segmentAge >= 0 && s.segmentAge < 0.48) {
        order = this.drawLightSpill(element, s, g, order);
      } else if (g.lightSpill) {
        g.lightSpill.visible = false;
      }
      // Apply directional motion blur vector and blend mode cleanly to raster/text/path/device meshes too.
      for (const m of [g.text, g.glyphs?.mesh, g.math?.mesh, g.graph?.mesh, g.path?.mesh, g.device?.mesh, g.line]) {
        if (!m) continue;
        applyBlendMode(m.material, element.blendMode);
        if (m.material.uniforms.motionVelPx) {
          (m.material.uniforms.motionVelPx.value as THREE.Vector2).set(velLocalX, velLocalY);
        }
      }
      // A wipe on or off: everything it's drawn with is masked by the same sweeping edge.
      const wiping = s.wipe && element.kind !== "graph" && element.kind !== "connector" && element.kind !== "path" ? s.wipe : undefined;
      for (const m of [g.box, g.text, g.math?.mesh, g.device?.mesh]) {
        const wu = m?.material.uniforms.wipe;
        if (!wu) continue;
        (wu.value as THREE.Vector4).set(wiping ? 1 : 0, s.draw, WIPE_KIND[wiping ?? "right"], 0);
      }
    }
    for (const [id, g] of this.gfx) {
      if (drawn.has(id)) continue;
      if (g.box) g.box.visible = false;
      if (g.line) g.line.visible = false;
      if (g.math) g.math.mesh.visible = false;
      if (g.graph) g.graph.mesh.visible = false;
      if (g.path) g.path.mesh.visible = false;
      if (g.device) g.device.mesh.visible = false;
      if (g.shockwave) g.shockwave.visible = false;
      if (g.lightSpill) g.lightSpill.visible = false;
      this.hideText(g);
    }
    this.renderer.render(this.scene, this.camera);
  }

  // An icon filling its box, drawn white for the element's own size and tinted - its colour animates
  // for free.
  private drawIcon(element: StageElement, s: SampledElement, g: ElementGfx, blurPx: number, order: number): number {
    const scale = this.scale;
    const box = this.iconRaster(element, g);
    const icon = g.icon!;
    g.text ??= this.mesh(rasterMaterial());
    const u = g.text.material.uniforms;
    u.map.value = icon.texture;
    u.texSize.value.set(icon.canvas.width, icon.canvas.height);
    u.useTint.value = 1;
    setRgba(u.tint.value, s.rgba, s.color ?? "#111111");
    u.opacity.value = s.opacity;
    u.blurPx.value = blurPx;
    // Centred in the box, scaled with it as the box springs.
    const k = Math.min(s.width, s.height) / box;
    const w = (icon.canvas.width / scale) * k;
    this.place(g.text, s, s.width / 2 - w / 2, s.height / 2 - w / 2, w, w, order++);
    return order;
  }

  // A multi-point solid Bezier curve / ribbon with exact arc-length trimStart..trimEnd & Fast Snake slither animation.
  private drawPathRibbon(element: StageElement, s: SampledElement, g: ElementGfx, blurPx: number, order: number, t: number): number {
    const spec = element.path;
    if (!spec || spec.points.length < 2) {
      if (g.path) g.path.mesh.visible = false;
      return order;
    }
    const scale = this.scale;
    const snake = spec.snake?.enabled ? spec.snake : null;
    const snakeWave = snake ? Math.max(0, Math.min(60, snake.wave ?? 14)) : 0;
    const thick = Math.max(1, spec.thickness);
    const pad = Math.ceil(thick * 1.4 + snakeWave + (spec.shadow ? spec.shadow.blur + Math.max(Math.abs(spec.shadow.x ?? 0), Math.abs(spec.shadow.y ?? 0)) : 0) + 12);
    const w = Math.max(1, s.width);
    const h = Math.max(1, s.height);
    let t0 = Math.max(0, Math.min(1, s.trimStart ?? 0));
    let t1 = Math.max(0, Math.min(1, s.trimEnd ?? 1));
    let wavePhase = 0;
    if (snake) {
      const spd = Math.max(0.2, Math.min(4, snake.speed ?? 1.25));
      const bodyLen = Math.max(0.12, Math.min(0.9, snake.length ?? 0.45));
      const age = Math.max(0, s.segmentAge ?? t);
      const cycle = 1 + bodyLen;
      const head = (age * spd) % cycle;
      t1 = Math.max(0, Math.min(1, head));
      t0 = Math.max(0, Math.min(1, head - bodyLen));
      wavePhase = t * spd * 7.2;
    }
    const ink = s.color ?? "#2563eb";
    const ptKey = spec.points.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)},${p.cx1 ?? ""},${p.cy1 ?? ""},${p.cx2 ?? ""},${p.cy2 ?? ""}`).join(";");
    const key = `${ptKey}|${w.toFixed(1)}x${h.toFixed(1)}|${thick}|${spec.caps ?? "round"}|${spec.closed ? 1 : 0}|${spec.dash?.join(",") ?? ""}|${ink}|${t0.toFixed(4)}|${t1.toFixed(4)}|${snakeWave > 0 ? wavePhase.toFixed(3) : 0}|${scale.toFixed(3)}`;
    if (!g.path || g.path.key !== key) {
      const canvas = g.path?.canvas ?? document.createElement("canvas");
      const pw = Math.max(1, Math.ceil((w + 2 * pad) * scale));
      const ph = Math.max(1, Math.ceil((h + 2 * pad) * scale));
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      const ctx = canvas.getContext("2d")!;
      ctx.clearRect(0, 0, pw, ph);
      if (t1 > t0 + 1e-4) {
        const ox = pad * scale;
        const oy = pad * scale;
        const sw = w * scale;
        const sh = h * scale;
        const pts = spec.points.map((p, idx) => {
          const isInterior = idx > 0 && idx < spec.points.length - 1;
          const dyWave = isInterior && snakeWave > 0.5 ? Math.sin(wavePhase + idx * 1.9) * snakeWave * scale : 0;
          return {
            x: ox + p.x * sw,
            y: oy + p.y * sh + dyWave,
            cx1: p.cx1 !== undefined ? ox + p.cx1 * sw : undefined,
            cy1: p.cy1 !== undefined ? oy + p.cy1 * sh + dyWave : undefined,
            cx2: p.cx2 !== undefined ? ox + p.cx2 * sw : undefined,
            cy2: p.cy2 !== undefined ? oy + p.cy2 * sh + dyWave : undefined,
          };
        });
        const segCount = spec.closed ? pts.length : pts.length - 1;
        const poly: { x: number; y: number; dist: number }[] = [];
        let totalLen = 0;
        const stepsPerSeg = 36;
        for (let i = 0; i < segCount; i++) {
          const p0 = pts[(i - 1 + pts.length) % pts.length];
          const p1 = pts[i];
          const p2 = pts[(i + 1) % pts.length];
          const p3 = pts[(i + 2) % pts.length];
          const c1x = p1.cx1 ?? p1.x + (p2.x - (i === 0 && !spec.closed ? p1.x : p0.x)) / 6;
          const c1y = p1.cy1 ?? p1.y + (p2.y - (i === 0 && !spec.closed ? p1.y : p0.y)) / 6;
          const c2x = p2.cx2 ?? p2.x - ((i === segCount - 1 && !spec.closed ? p2.x : p3.x) - p1.x) / 6;
          const c2y = p2.cy2 ?? p2.y - ((i === segCount - 1 && !spec.closed ? p2.y : p3.y) - p1.y) / 6;
          for (let st = i === 0 ? 0 : 1; st <= stepsPerSeg; st++) {
            const u = st / stepsPerSeg;
            const iu = 1 - u;
            const bx = iu * iu * iu * p1.x + 3 * iu * iu * u * c1x + 3 * iu * u * u * c2x + u * u * u * p2.x;
            const by = iu * iu * iu * p1.y + 3 * iu * iu * u * c1y + 3 * iu * u * u * c2y + u * u * u * p2.y;
            if (poly.length > 0) {
              const prev = poly[poly.length - 1];
              totalLen += Math.hypot(bx - prev.x, by - prev.y);
            }
            poly.push({ x: bx, y: by, dist: totalLen });
          }
        }
        if (poly.length >= 2 && totalLen > 0.5) {
          const dStart = t0 * totalLen;
          const dEnd = t1 * totalLen;
          const sampleAt = (d: number) => {
            if (d <= 0) return { x: poly[0].x, y: poly[0].y };
            if (d >= totalLen) return { x: poly[poly.length - 1].x, y: poly[poly.length - 1].y };
            let lo = 0;
            let hi = poly.length - 1;
            while (lo + 1 < hi) {
              const mid = (lo + hi) >> 1;
              if (poly[mid].dist <= d) lo = mid;
              else hi = mid;
            }
            const a = poly[lo];
            const b = poly[hi];
            const f = (d - a.dist) / Math.max(1e-6, b.dist - a.dist);
            return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };
          };
          const startPt = sampleAt(dStart);
          const endPt = sampleAt(dEnd);
          ctx.save();
          if (spec.shadow) {
            ctx.shadowColor = spec.shadow.color;
            ctx.shadowBlur = spec.shadow.blur * scale;
            ctx.shadowOffsetX = (spec.shadow.x ?? 0) * scale;
            ctx.shadowOffsetY = (spec.shadow.y ?? 0) * scale;
          }
          ctx.strokeStyle = ink;
          ctx.lineWidth = thick * scale;
          ctx.lineCap = spec.caps ?? "round";
          ctx.lineJoin = "round";
          if (spec.dash && spec.dash.length === 2) {
            ctx.setLineDash([Math.max(1, spec.dash[0] * scale), Math.max(1, spec.dash[1] * scale)]);
          }
          ctx.beginPath();
          ctx.moveTo(startPt.x, startPt.y);
          for (let i = 0; i < poly.length; i++) {
            if (poly[i].dist > dStart && poly[i].dist < dEnd) ctx.lineTo(poly[i].x, poly[i].y);
          }
          ctx.lineTo(endPt.x, endPt.y);
          ctx.stroke();
          ctx.restore();
        }
      }
      const animated = s.moving;
      const shape = `${pw}x${ph}x${animated ? 0 : 1}`;
      if (g.path && g.path.shape === shape) {
        g.path.texture.needsUpdate = true;
        g.path.key = key;
      } else {
        g.path?.texture.dispose();
        const texture = canvasTexture(canvas);
        texture.generateMipmaps = !animated;
        texture.minFilter = animated ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
        this.renderer.initTexture(texture);
        g.path = { key, canvas, texture, mesh: g.path?.mesh ?? this.mesh(rasterMaterial()), shape };
      }
    }
    const m = g.path!;
    const u = m.mesh.material.uniforms;
    u.map.value = m.texture;
    u.texSize.value.set(m.canvas.width, m.canvas.height);
    u.useTint.value = 0;
    u.opacity.value = s.opacity;
    u.blurPx.value = blurPx;
    const cw = m.canvas.width / scale;
    const ch = m.canvas.height / scale;
    this.place(m.mesh, s, s.width / 2 - cw / 2, s.height / 2 - ch / 2, cw, ch, order++);
    return order;
  }

  // A photorealistic studio device bezel (Studio Display, MacBook, Browser Window, Phone) housing
  // a real screenshot (swappable per beat via screenSrc) with optional animated diagonal glass glint.
  private drawDeviceMockup(element: StageElement, s: SampledElement, g: ElementGfx, blurPx: number, order: number, t: number): number {
    const dev = element.device ?? { style: "studio" as const, screenSrc: "" };
    const scale = this.scale;
    const w = Math.max(20, s.width);
    const h = Math.max(20, s.height);
    const shadow = element.shape?.shadow;
    const pad = Math.ceil((shadow ? shadow.blur * 1.4 + Math.max(Math.abs(shadow.x ?? 0), Math.abs(shadow.y ?? 0)) : 32) + 16);
    const activeSrc = s.screenSrc ?? dev.screenSrc ?? "";
    const loadedImg = activeSrc ? stageImage(activeSrc) : undefined;
    const glintPhase = dev.glint ? ((t * 0.32) % 1.0) : -1;
    const key = `${dev.style}|${dev.bezelColor ?? ""}|${dev.screenFit ?? "cover"}|${dev.addressText ?? ""}|${activeSrc}|${loadedImg ? 1 : 0}|${w.toFixed(1)}x${h.toFixed(1)}|${scale.toFixed(3)}|${dev.glint ? glintPhase.toFixed(3) : "noglint"}`;
    if (!g.device || g.device.key !== key) {
      const canvas = g.device?.canvas ?? document.createElement("canvas");
      const pw = Math.max(1, Math.ceil((w + 2 * pad) * scale));
      const ph = Math.max(1, Math.ceil((h + 2 * pad) * scale));
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      const ctx = canvas.getContext("2d")!;
      ctx.clearRect(0, 0, pw, ph);
      const bx = pad * scale;
      const by = pad * scale;
      const bw = w * scale;
      const bh = h * scale;
      const outerR = Math.min(bw, bh) * (dev.style === "phone" ? 0.13 : dev.style === "browser" ? 0.028 : 0.036);
      const bezelColor = dev.bezelColor || "#0f1117";

      // 1. Studio floor shadow + outer aluminum rim + obsidian chassis
      ctx.save();
      if (shadow) {
        ctx.shadowColor = shadow.color;
        ctx.shadowBlur = shadow.blur * scale;
        ctx.shadowOffsetX = (shadow.x ?? 0) * scale;
        ctx.shadowOffsetY = (shadow.y ?? 0) * scale;
      } else {
        ctx.shadowColor = "rgba(15,23,42,0.34)";
        ctx.shadowBlur = 54 * scale;
        ctx.shadowOffsetY = 22 * scale;
      }
      const bodyH = dev.style === "macbook" ? bh * 0.94 : bh;
      const bodyX = dev.style === "macbook" ? bx + bw * 0.05 : bx;
      const bodyW = dev.style === "macbook" ? bw * 0.9 : bw;
      const bezelGrad = ctx.createLinearGradient(bodyX, by, bodyX, by + bodyH);
      bezelGrad.addColorStop(0, "#272c38");
      bezelGrad.addColorStop(0.14, bezelColor);
      bezelGrad.addColorStop(1, "#090b10");
      ctx.fillStyle = bezelGrad;
      ctx.beginPath();
      ctx.roundRect(bodyX, by, bodyW, bodyH, outerR);
      ctx.fill();
      ctx.restore();

      // Crisp specular metallic border
      ctx.strokeStyle = "rgba(255,255,255,0.26)";
      ctx.lineWidth = Math.max(1, 1.5 * scale);
      ctx.beginPath();
      ctx.roundRect(bodyX + 0.75 * scale, by + 0.75 * scale, bodyW - 1.5 * scale, bodyH - 1.5 * scale, outerR);
      ctx.stroke();

      // Optional MacBook aluminum base lip
      if (dev.style === "macbook") {
        const baseY = by + bodyH - 2 * scale;
        const baseH = Math.max(8 * scale, bh * 0.055);
        const baseGrad = ctx.createLinearGradient(bx, baseY, bx + bw, baseY);
        baseGrad.addColorStop(0, "#64748b");
        baseGrad.addColorStop(0.12, "#cbd5e1");
        baseGrad.addColorStop(0.5, "#e2e8f0");
        baseGrad.addColorStop(0.88, "#cbd5e1");
        baseGrad.addColorStop(1, "#475569");
        ctx.fillStyle = baseGrad;
        ctx.beginPath();
        ctx.roundRect(bx, baseY, bw, baseH, [2 * scale, 2 * scale, baseH * 0.8, baseH * 0.8]);
        ctx.fill();
        // Thumb indent notch
        ctx.fillStyle = "rgba(15,23,42,0.28)";
        ctx.beginPath();
        ctx.roundRect(bx + bw * 0.43, baseY, bw * 0.14, baseH * 0.36, [0, 0, 6 * scale, 6 * scale]);
        ctx.fill();
      }

      // 2. Compute screen viewport rect
      const inset = Math.max(6 * scale, Math.min(bodyW, bodyH) * (dev.style === "phone" ? 0.042 : dev.style === "browser" ? 0.008 : 0.02));
      const topBarH = dev.style === "browser" ? Math.max(28 * scale, bodyH * 0.068) : 0;
      const sx = bodyX + inset;
      const sy = by + inset + topBarH;
      const sw = Math.max(4, bodyW - inset * 2);
      const sh = Math.max(4, bodyH - inset * 2 - topBarH);
      const screenR = Math.max(4 * scale, outerR - inset * 0.65);

      // Browser top chrome bar (traffic lights + pill address bar)
      if (dev.style === "browser") {
        const dotR = Math.max(3 * scale, topBarH * 0.16);
        const dotY = by + inset + topBarH * 0.5;
        const dotX0 = bodyX + inset + topBarH * 0.65;
        ["#ff5f57", "#febc2e", "#28c840"].forEach((col, di) => {
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.arc(dotX0 + di * dotR * 3.1, dotY, dotR, 0, Math.PI * 2);
          ctx.fill();
        });
        const pillW = bodyW * 0.42;
        const pillH = topBarH * 0.58;
        ctx.fillStyle = "rgba(255,255,255,0.08)";
        ctx.beginPath();
        ctx.roundRect(bodyX + (bodyW - pillW) / 2, dotY - pillH / 2, pillW, pillH, pillH / 2);
        ctx.fill();
        ctx.fillStyle = "rgba(255,255,255,0.58)";
        ctx.font = `600 ${Math.round(pillH * 0.52)}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(dev.addressText || "briefcast.app", bodyX + bodyW / 2, dotY + 0.5 * scale);
      }

      // 3. Clipped Screen Area (real screenshot or sleek placeholder)
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(sx, sy, sw, sh, dev.style === "browser" ? [0, 0, screenR, screenR] : screenR);
      ctx.clip();

      if (loadedImg) {
        const fitCover = (dev.screenFit ?? "cover") === "cover";
        const boxAsp = sw / sh;
        const imgAsp = loadedImg.width / Math.max(1, loadedImg.height);
        let dw = sw;
        let dh = sh;
        if (fitCover ? imgAsp > boxAsp : imgAsp < boxAsp) {
          dh = sh;
          dw = sh * imgAsp;
        } else {
          dw = sw;
          dh = sw / imgAsp;
        }
        ctx.fillStyle = "#0a0c12";
        ctx.fillRect(sx, sy, sw, sh);
        ctx.drawImage(loadedImg.source, sx + (sw - dw) / 2, sy + (sh - dh) / 2, dw, dh);
      } else {
        // High-craft built-in Briefcast Studio UI preview (until the user drops or right-click replaces with their own screenshot)
        ctx.fillStyle = "#0b0d13";
        ctx.fillRect(sx, sy, sw, sh);

        // Top studio nav bar
        const navH = sh * 0.085;
        ctx.fillStyle = "#12151f";
        ctx.fillRect(sx, sy, sw, navH);
        const navTabs = ["Media", "Edit", "Motion", "Color", "Audio", "Deliver"];
        const tabW = sw * 0.068;
        const tabsX0 = sx + (sw - navTabs.length * (tabW + sw * 0.008)) / 2;
        navTabs.forEach((tab, ti) => {
          const tx = tabsX0 + ti * (tabW + sw * 0.008);
          const ty = sy + navH * 0.2;
          const th = navH * 0.6;
          ctx.fillStyle = ti === 3 ? "rgba(37,99,235,0.38)" : "rgba(255,255,255,0.06)";
          ctx.beginPath();
          ctx.roundRect(tx, ty, tabW, th, th * 0.3);
          ctx.fill();
          ctx.fillStyle = ti === 3 ? "#93c5fd" : "rgba(255,255,255,0.62)";
          ctx.font = `600 ${Math.max(8, Math.round(th * 0.48))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(tab, tx + tabW / 2, ty + th / 2);
        });
        // Export 4K button
        const expW = sw * 0.095;
        ctx.fillStyle = "#2563eb";
        ctx.beginPath();
        ctx.roundRect(sx + sw - expW - sw * 0.018, sy + navH * 0.2, expW, navH * 0.6, navH * 0.18);
        ctx.fill();
        ctx.fillStyle = "#ffffff";
        ctx.font = `700 ${Math.max(8, Math.round(navH * 0.3))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.fillText("Export 4K", sx + sw - expW / 2 - sw * 0.018, sy + navH * 0.5);

        // Middle 3-pane area
        const padM = sw * 0.014;
        const midY = sy + navH + padM;
        const midH = sh * 0.66;
        const leftW = sw * 0.18;
        const rightW = sw * 0.21;
        const centerX = sx + padM + leftW + padM;
        const centerW = sw - leftW - rightW - padM * 4;

        // Left AI FX panel
        ctx.fillStyle = "#12151f";
        ctx.beginPath();
        ctx.roundRect(sx + padM, midY, leftW, midH, 10 * scale);
        ctx.fill();
        const fxItems = [
          { lbl: "MagicMask GPU", bg: "rgba(59,130,246,0.22)", fg: "#93c5fd" },
          { lbl: "Blur Everyone Else", bg: "rgba(16,185,129,0.20)", fg: "#6ee7b7" },
          { lbl: "Text Behind Subject", bg: "rgba(168,85,247,0.22)", fg: "#d8b4fe" },
          { lbl: "Whisper Captions", bg: "rgba(245,158,11,0.20)", fg: "#fde68a" },
          { lbl: "AI Subject Flash", bg: "rgba(244,63,94,0.20)", fg: "#fda4af" },
        ];
        fxItems.forEach((fx, fi) => {
          const fy = midY + midH * (0.08 + fi * 0.175);
          const fh = midH * 0.135;
          ctx.fillStyle = fx.bg;
          ctx.beginPath();
          ctx.roundRect(sx + padM + leftW * 0.08, fy, leftW * 0.84, fh, 7 * scale);
          ctx.fill();
          ctx.fillStyle = fx.fg;
          ctx.font = `700 ${Math.max(8, Math.round(fh * 0.28))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
          ctx.textAlign = "left";
          ctx.fillText(fx.lbl, sx + padM + leftW * 0.13, fy + fh / 2);
        });

        // Center Video Preview Viewport
        const vpGrad = ctx.createLinearGradient(centerX, midY, centerX + centerW, midY + midH);
        vpGrad.addColorStop(0, "#1d4ed8");
        vpGrad.addColorStop(0.55, "#6d28d9");
        vpGrad.addColorStop(1, "#0284c7");
        ctx.fillStyle = vpGrad;
        ctx.beginPath();
        ctx.roundRect(centerX, midY, centerW, midH, 10 * scale);
        ctx.fill();
        // Broadcast arcs emblem inside preview
        const cxm = centerX + centerW / 2;
        const cym = midY + midH * 0.45;
        const emR = Math.min(centerW, midH) * 0.14;
        ctx.fillStyle = "rgba(255,255,255,0.95)";
        ctx.beginPath();
        ctx.roundRect(cxm - emR, cym - emR, emR * 2, emR * 2, emR * 0.42);
        ctx.fill();
        ctx.strokeStyle = "#1d4ed8";
        ctx.lineWidth = Math.max(2, emR * 0.16);
        ctx.lineCap = "round";
        [0.42, 0.72, 1.02].forEach((rr) => {
          ctx.beginPath();
          ctx.arc(cxm - emR * 0.48, cym + emR * 0.48, emR * rr, -Math.PI * 0.5, 0);
          ctx.stroke();
        });
        // Caption pill
        const capW = centerW * 0.44;
        const capH = midH * 0.12;
        ctx.fillStyle = "rgba(10,12,18,0.86)";
        ctx.beginPath();
        ctx.roundRect(cxm - capW / 2, midY + midH * 0.76, capW, capH, capH * 0.35);
        ctx.fill();
        ctx.fillStyle = "#fde047";
        ctx.font = `800 ${Math.max(9, Math.round(capH * 0.48))}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
        ctx.textAlign = "center";
        ctx.fillText("ONE LOCAL STUDIO.", cxm, midY + midH * 0.76 + capH / 2);

        // Right Color Wheels Panel
        const rx = sx + sw - padM - rightW;
        ctx.fillStyle = "#12151f";
        ctx.beginPath();
        ctx.roundRect(rx, midY, rightW, midH, 10 * scale);
        ctx.fill();
        const wr = Math.min(rightW * 0.19, midH * 0.14);
        const wheelPos = [
          [rx + rightW * 0.28, midY + midH * 0.24],
          [rx + rightW * 0.72, midY + midH * 0.24],
          [rx + rightW * 0.28, midY + midH * 0.54],
          [rx + rightW * 0.72, midY + midH * 0.54],
        ];
        wheelPos.forEach(([wx, wy]) => {
          const wg = ctx.createRadialGradient(wx, wy, wr * 0.15, wx, wy, wr);
          wg.addColorStop(0, "#18181b");
          wg.addColorStop(0.7, "#2563eb");
          wg.addColorStop(1, "#f43f5e");
          ctx.fillStyle = wg;
          ctx.beginPath();
          ctx.arc(wx, wy, wr, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = "rgba(255,255,255,0.28)";
          ctx.lineWidth = Math.max(1, 1.5 * scale);
          ctx.stroke();
        });
        // Scope bars
        ctx.fillStyle = "#38bdf8";
        ctx.beginPath();
        ctx.roundRect(rx + rightW * 0.1, midY + midH * 0.76, rightW * 0.8, 6 * scale, 3 * scale);
        ctx.fill();
        ctx.fillStyle = "#22c55e";
        ctx.beginPath();
        ctx.roundRect(rx + rightW * 0.1, midY + midH * 0.84, rightW * 0.62, 6 * scale, 3 * scale);
        ctx.fill();

        // Bottom Multi-Track Timeline + animated red playhead
        const tlY = midY + midH + padM;
        const tlH = sy + sh - tlY - padM;
        ctx.fillStyle = "#080a0f";
        ctx.beginPath();
        ctx.roundRect(sx + padM, tlY, sw - padM * 2, tlH, 10 * scale);
        ctx.fill();
        const laneH = tlH * 0.28;
        const tlw = sw - padM * 4;
        const tlx = sx + padM * 2;
        const drawClip = (xFrac: number, wFrac: number, lane: number, col: string) => {
          ctx.fillStyle = col;
          ctx.beginPath();
          ctx.roundRect(tlx + tlw * xFrac, tlY + tlH * (0.16 + lane * 0.38), tlw * wFrac, laneH, 5 * scale);
          ctx.fill();
        };
        drawClip(0, 0.42, 0, "#2563eb");
        drawClip(0.43, 0.31, 0, "#7c3aed");
        drawClip(0.75, 0.25, 0, "#0ea5e9");
        drawClip(0, 0.24, 1, "#10b981");
        drawClip(0.25, 0.44, 1, "#f59e0b");
        drawClip(0.70, 0.30, 1, "#ec4899");
        const phX = tlx + (((t * 0.18) % 0.88) + 0.06) * tlw;
        ctx.fillStyle = "#ef4444";
        ctx.fillRect(phX, tlY, Math.max(2, 2.5 * scale), tlH);
      }

      // 4. Diagonal Specular Glass Glint Sweep
      if (dev.glint && glintPhase >= 0) {
        const sweepX = sx - sw * 0.5 + glintPhase * sw * 2.0;
        ctx.save();
        ctx.translate(sweepX, sy + sh / 2);
        ctx.rotate((22 * Math.PI) / 180);
        const gw = sw * 0.28;
        const gg = ctx.createLinearGradient(-gw, 0, gw, 0);
        gg.addColorStop(0, "rgba(255,255,255,0)");
        gg.addColorStop(0.5, "rgba(255,255,255,0.16)");
        gg.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = gg;
        ctx.fillRect(-gw, -sh, gw * 2, sh * 2);
        ctx.restore();
      }
      ctx.restore();

      // Phone Dynamic Island pill or Studio/MacBook webcam dot
      if (dev.style === "phone") {
        const islW = sw * 0.28;
        const islH = Math.max(12 * scale, sh * 0.032);
        ctx.fillStyle = "#050608";
        ctx.beginPath();
        ctx.roundRect(sx + (sw - islW) / 2, sy + islH * 0.55, islW, islH, islH / 2);
        ctx.fill();
      } else if (dev.style === "studio" || dev.style === "macbook") {
        ctx.fillStyle = "rgba(255,255,255,0.16)";
        ctx.beginPath();
        ctx.arc(bodyX + bodyW / 2, by + inset * 0.5, Math.max(2 * scale, inset * 0.22), 0, Math.PI * 2);
        ctx.fill();
      }

      const animated = s.moving || Boolean(dev.glint);
      const shape = `${pw}x${ph}x${animated ? 0 : 1}`;
      if (g.device && g.device.shape === shape) {
        g.device.texture.needsUpdate = true;
        g.device.key = key;
      } else {
        g.device?.texture.dispose();
        const texture = canvasTexture(canvas);
        texture.generateMipmaps = !animated;
        texture.minFilter = animated ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
        this.renderer.initTexture(texture);
        g.device = { key, canvas, texture, mesh: g.device?.mesh ?? this.mesh(rasterMaterial()), shape };
      }
    }
    const m = g.device!;
    const u = m.mesh.material.uniforms;
    u.map.value = m.texture;
    u.texSize.value.set(m.canvas.width, m.canvas.height);
    u.useTint.value = 0;
    u.opacity.value = s.opacity;
    u.blurPx.value = blurPx;
    const cw = m.canvas.width / scale;
    const ch = m.canvas.height / scale;
    this.place(m.mesh, s, s.width / 2 - cw / 2, s.height / 2 - ch / 2, cw, ch, order++);
    return order;
  }

  // Expanding luminous shockwave ring pulse when an element enters or retargets.
  // Cinetic Light-on-Contact: additive colored light spill that blooms on arrival (4 frames)
  // and decays organically over ~16 frames onto neighboring cards and surfaces.
  private drawLightSpill(element: StageElement, s: SampledElement, g: ElementGfx, order: number): number {
    const spec = element.fx?.lightSpill;
    if (!spec?.enabled) {
      if (g.lightSpill) g.lightSpill.visible = false;
      return order;
    }
    const age = s.segmentAge ?? 1;
    if (age < 0 || age >= 0.48) {
      if (g.lightSpill) g.lightSpill.visible = false;
      return order;
    }
    const attack = Math.min(1, age / 0.065);
    const decay = age <= 0.065 ? 1 : Math.exp(-(age - 0.065) / 0.14);
    const intensity = Math.max(0, Math.min(1, spec.intensity ?? 0.65)) * attack * decay;
    if (intensity < 0.005) {
      if (g.lightSpill) g.lightSpill.visible = false;
      return order;
    }
    g.lightSpill ??= this.mesh(boxMaterial());
    const scale = this.scale;
    const rad = Math.max(40, spec.radius ?? 140);
    const w = s.width + rad * 2;
    const h = s.height + rad * 2;
    const u = g.lightSpill.material.uniforms;
    setRgba(u.color.value, undefined, spec.color ?? s.color ?? "#38bdf8");
    u.color.value.w = intensity * 0.72;
    u.color2.value.set(u.color.value.x, u.color.value.y, u.color.value.z, 0);
    u.useGrad.value = 1;
    u.gradType.value = 1;
    u.gradDir.value.set(1, 0);
    u.useMap.value = 0;
    u.formA.value = 1; // smooth ellipse
    u.shapeMix.value = 1;
    u.strokePx.value = 0;
    u.strokeOut.value = 0;
    u.dash.value.set(0, 0, 0, 0);
    u.borderAnim.value.set(0, 0, 0, 0);
    u.bgPattern.value.set(0, 48, 0, 0);
    u.bgEffects.value.set(0, 0, 0, 0);
    u.sheen.value.set(0, 0, 0, 0);
    u.chromatic.value = 0;
    u.motionVelPx.value.set(0, 0);
    u.shadowColor.value.set(0, 0, 0, 0);
    u.wipe.value.set(0, 1, 0, 0);
    u.size.value.set(w * scale, h * scale);
    u.margin.value = 0;
    u.radius.value = 0;
    u.blurPx.value = rad * 0.22 * scale;
    u.opacity.value = s.opacity;
    applyBlendMode(g.lightSpill.material, "add");
    this.place(g.lightSpill, s, -rad, -rad, w, h, order++);
    return order;
  }

  private drawShockwave(element: StageElement, s: SampledElement, g: ElementGfx, order: number): number {
    const age = s.segmentAge ?? 1;
    const p = Math.max(0, Math.min(1, age / 0.78));
    if (p >= 1) {
      if (g.shockwave) g.shockwave.visible = false;
      return order;
    }
    g.shockwave ??= this.mesh(boxMaterial());
    const scale = this.scale;
    const baseSide = Math.max(80, Math.min(s.width, s.height) * 0.9);
    const curSide = baseSide * (0.85 + p * 1.9);
    const u = g.shockwave.material.uniforms;
    setRgba(u.color.value, undefined, element.fx?.shockwaveColor ?? "#38bdf8");
    u.useGrad.value = 0;
    u.useMap.value = 0;
    u.strokePx.value = 0;
    u.strokeOut.value = 0;
    u.dash.value.set(0, 0, 0, 0);
    u.borderAnim.value.set(0, 0, 0, 0);
    u.bgPattern.value.set(0, 48, 0, 0);
    u.bgEffects.value.set(0, 0, 0, 0);
    u.sheen.value.set(0, 0, 0, 0);
    u.chromatic.value = 0;
    u.wipe.value.set(0, 1, 0, 0);
    u.shadowColor.value.set(0, 0, 0, 0);
    u.formA.value = 3; // Ring SDF
    u.shapeMix.value = 1;
    u.paramsA.value.set(0, 0.94, Math.PI * 2, 0);
    u.capsA.value = 1;
    u.countA.value = 0;
    u.size.value.set(curSide * scale, curSide * scale);
    const blur = (4 + p * 10) * scale;
    const margin = Math.ceil(blur * 3 + 4) / scale;
    u.margin.value = margin * scale;
    u.blurPx.value = blur;
    u.opacity.value = (1 - p) * (1 - p) * 0.72 * s.opacity;
    applyBlendMode(g.shockwave.material, "add");
    this.place(
      g.shockwave,
      s,
      s.width / 2 - curSide / 2 - margin,
      s.height / 2 - curSide / 2 - margin,
      curSide + 2 * margin,
      curSide + 2 * margin,
      order++
    );
    return order;
  }

  // A graph filling its box, drawn into a canvas at the output's resolution (stageGraph.drawGraph).
  private drawGraphElement(compiled: CompiledStage, element: StageElement, s: SampledElement, g: ElementGfx, blurPx: number, order: number, t: number): number {
    const state = s.graph;
    if (!state) {
      if (g.graph) g.graph.mesh.visible = false;
      return order;
    }
    const scale = this.scale;
    const margin = rasterMargin(element);
    const w = Math.max(1, s.width);
    const h = Math.max(1, s.height);
    const ink = s.color ?? "#111111";
    const morphing = !!s.morphGraph && s.morph !== undefined && s.morph < 1;
    // Still: the same picture until the state, box, colour or draw-on changes. Animating: every frame.
    const key = s.moving
      ? `live\u0000${t}\u0000${w}x${h}\u0000${s.draw}\u0000${ink}`
      : `${graphId(state)}\u0000${scale}\u0000${w.toFixed(1)}x${h.toFixed(1)}\u0000${ink}\u0000${s.draw.toFixed(4)}`;
    if (!g.graph || g.graph.key !== key) {
      const canvas = g.graph?.canvas ?? document.createElement("canvas");
      const pw = Math.ceil((w + 2 * margin) * scale);
      const ph = Math.ceil((h + 2 * margin) * scale);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      const ctx = canvas.getContext("2d")!;
      ctx.clearRect(0, 0, pw, ph);
      drawGraph(ctx, state, { scale, width: w, height: h, ink, draw: s.draw, t, since: s.graphSince ?? 0, channels: compiled.channels, from: morphing ? s.morphGraph : undefined, progress: s.morph }, margin * scale, margin * scale);
      const animated = s.moving || morphing;
      const shape = `${pw}x${ph}x${animated ? 0 : 1}`;
      if (g.graph && g.graph.shape === shape) {
        g.graph.texture.needsUpdate = true;
        g.graph.key = key;
      } else {
        g.graph?.texture.dispose();
        const texture = canvasTexture(canvas);
        texture.generateMipmaps = !animated;
        texture.minFilter = animated ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
        this.renderer.initTexture(texture);
        g.graph = { key, canvas, texture, mesh: g.graph?.mesh ?? this.mesh(rasterMaterial()), shape };
      }
    }
    const m = g.graph!;
    const u = m.mesh.material.uniforms;
    u.map.value = m.texture;
    u.texSize.value.set(m.canvas.width, m.canvas.height);
    u.useTint.value = 0;
    u.opacity.value = s.opacity;
    u.blurPx.value = blurPx;
    const cw = m.canvas.width / scale;
    const ch = m.canvas.height / scale;
    this.place(m.mesh, s, s.width / 2 - cw / 2, s.height / 2 - ch / 2, cw, ch, order++);
    return order;
  }

  // An equation centred in its box, drawn from its TeX layout at this resolution - or, mid-rewrite,
  // the frame of the old one becoming the new (stageMath.drawMathMorph).
  private drawEquation(element: StageElement, s: SampledElement, g: ElementGfx, blurPx: number, order: number): number {
    const scale = this.scale;
    const size = element.textLook?.fontSize ?? 64;
    const tex = s.text ?? "";
    const to = mathLayout(tex, size, MATH_INK);
    const from = s.morphFrom !== undefined ? mathLayout(s.morphFrom, size, MATH_INK) : null;
    if (!to) {
      if (g.math) g.math.mesh.visible = false;
      return order;
    }
    const ink = s.color ?? "#111111";
    const margin = rasterMargin(element);
    const w = Math.max(s.width, to.width, from?.width ?? 0);
    const h = Math.max(s.height, to.height, from?.height ?? 0);
    const morphing = !!from && s.morph !== undefined && s.morph < 1;
    const key = `${tex}\u0000${size}\u0000${scale}\u0000${ink}\u0000${Math.ceil(w)}x${Math.ceil(h)}\u0000${morphing ? `${s.morphFrom}\u0000${s.morph!.toFixed(4)}` : ""}`;
    if (!g.math || g.math.key !== key) {
      const canvas = g.math?.canvas ?? document.createElement("canvas");
      const pw = Math.ceil((w + 2 * margin) * scale);
      const ph = Math.ceil((h + 2 * margin) * scale);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      const ctx = canvas.getContext("2d")!;
      ctx.clearRect(0, 0, pw, ph);
      if (morphing && from) {
        if (!g.math?.plan || g.math.plan.from !== s.morphFrom || g.math.plan.to !== tex) {
          if (g.math) g.math.plan = { from: s.morphFrom!, to: tex, plan: planMathMorph(from, to) };
        }
        const plan = g.math?.plan?.plan ?? planMathMorph(from, to);
        drawMathMorph(ctx, from, to, plan, s.morph!, scale, margin, margin, ink, { a: [from.width, from.height], b: [to.width, to.height], at: [w, h] });
      } else {
        drawMath(ctx, to, scale, margin + (w - to.width) / 2, margin + (h - to.height) / 2, ink);
      }
      // The same size and mip mode: the texture is refreshed in place; otherwise made anew (a WebGL
      // texture can't change size once allocated).
      const shape = `${pw}x${ph}x${morphing ? 0 : 1}`;
      if (g.math && g.math.shape === shape) {
        g.math.texture.needsUpdate = true;
        g.math.key = key;
      } else {
        g.math?.texture.dispose();
        const texture = canvasTexture(canvas);
        // Rewritten every frame of a morph: no mip chain to rebuild each time.
        texture.generateMipmaps = !morphing;
        texture.minFilter = morphing ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
        this.renderer.initTexture(texture);
        const mesh = g.math?.mesh ?? this.mesh(rasterMaterial());
        g.math = { key, canvas, texture, mesh, shape, plan: g.math?.plan };
      }
    }
    const m = g.math!;
    const u = m.mesh.material.uniforms;
    u.map.value = m.texture;
    u.texSize.value.set(m.canvas.width, m.canvas.height);
    u.useTint.value = 0;
    u.opacity.value = s.opacity;
    u.blurPx.value = blurPx;
    // The box springs; the equation stays its typeset size, centred in it.
    const cw = m.canvas.width / scale;
    const ch = m.canvas.height / scale;
    this.place(m.mesh, s, s.width / 2 - cw / 2, s.height / 2 - ch / 2, cw, ch, order++);
    return order;
  }

  // The icon's white raster for its size at this scale (redrawn only when either changes); returns
  // the box it was drawn for.
  private iconRaster(element: StageElement, g: ElementGfx): number {
    const scale = this.scale;
    const margin = rasterMargin(element);
    // Inside a frame the glyph sits at 60%, the reference's proportion.
    const inset = element.icon?.frame ? 0.6 : 1;
    const box = Math.max(4, Math.min(element.props.width, element.props.height));
    const size = box * inset;
    const name = element.icon?.name ?? "star";
    const key = `${name}\u0000${size}\u0000${scale}`;
    if (!g.icon || g.icon.key !== key) {
      const canvas = g.icon?.canvas ?? document.createElement("canvas");
      const px = Math.ceil((size + 2 * margin) * scale);
      canvas.width = canvas.height = px;
      const ctx = canvas.getContext("2d")!;
      ctx.clearRect(0, 0, px, px);
      drawStickerIcon(ctx, name as StickerIcon, px / 2, px / 2, size * scale, "#ffffff");
      g.icon?.texture.dispose();
      const texture = canvasTexture(canvas);
      this.renderer.initTexture(texture);
      g.icon = { key, canvas, texture };
    }
    return box;
  }

  // A connector between two elements' boxes as they are now: supports straight (shader fast path),
  // live curved S-Bezier, and live orthogonal elbow routing with draw-on animation and arrowheads.
  private drawConnector(
    element: StageElement,
    s: SampledElement,
    g: ElementGfx,
    boxes: Map<string, SampledElement>,
    byId: Map<string, StageElement>,
    shiftOf: (id: string) => StageOffset | null,
    blurPx: number,
    t: number,
    order: number
  ): number {
    const c = element.connector;
    const hide = () => {
      if (g.line) g.line.visible = false;
      if (g.path) g.path.mesh.visible = false;
      return order;
    };
    if (!c) return hide();

    const resolveEnd = (id: string): { box: { x: number; y: number; width: number; height: number }; opacity: number } | null => {
      const live = boxes.get(id);
      if (live) return { box: live, opacity: live.opacity };
      // For curved/orthogonal connectors that draw toward a delayed target before the target pops in,
      // fall back to the target element's rest box (plus any live drag shift).
      if (!c.routing || c.routing === "straight") return null;
      const el = byId.get(id);
      if (!el) return null;
      const sh = shiftOf(id);
      return {
        box: {
          x: el.props.x + (sh?.dx ?? 0),
          y: el.props.y + (sh?.dy ?? 0),
          width: Math.max(1, el.props.width + (sh?.dw ?? 0)),
          height: Math.max(1, el.props.height + (sh?.dh ?? 0)),
        },
        opacity: 1,
      };
    };

    const endA = resolveEnd(c.from);
    const endB = resolveEnd(c.to);
    if (!endA || !endB) return hide();

    // Live curved S-Bezier, orthogonal elbow, or arrowed connector -> rendered via crisp cached HiDPI path texture
    const useCurvedOrOrtho = (c.routing && c.routing !== "straight") || c.endArrow === "triangle";
    if (useCurvedOrOrtho) {
      if (g.line) g.line.visible = false;
      const geo = resolveStageConnectorGeometry(endA.box, endB.box, c);
      if (!geo || geo.points.length < 2 || geo.totalLength < 0.5) return hide();

      const scale = this.scale;
      const thick = Math.max(1, c.thickness);
      const arrowLen = c.endArrow === "triangle" ? Math.max(10, thick * 3.8) : 0;
      const pad = Math.max(12, Math.ceil(thick * 2.5 + arrowLen));

      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of geo.points) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      const bx = minX - pad;
      const by = minY - pad;
      const bw = Math.max(pad * 2, maxX - minX + pad * 2);
      const bh = Math.max(pad * 2, maxY - minY + pad * 2);

      const drawnFrac = Math.max(0, Math.min(1, s.draw));
      const ink = s.color ?? "#2563eb";
      const flowShift = c.flow ? (c.flow * t) % 1000 : 0;
      const key = `conn|${c.routing}|${c.style}|${c.endArrow ?? "none"}|${thick.toFixed(1)}|${ink}|${drawnFrac.toFixed(4)}|${flowShift.toFixed(1)}|${endA.box.x.toFixed(1)},${endA.box.y.toFixed(1)},${endA.box.width.toFixed(1)},${endA.box.height.toFixed(1)}|${endB.box.x.toFixed(1)},${endB.box.y.toFixed(1)},${endB.box.width.toFixed(1)},${endB.box.height.toFixed(1)}|${c.curveOffset?.x ?? 0},${c.curveOffset?.y ?? 0}|${scale.toFixed(3)}`;

      if (!g.path || g.path.key !== key) {
        const canvas = g.path?.canvas ?? document.createElement("canvas");
        const pw = Math.max(1, Math.ceil(bw * scale));
        const ph = Math.max(1, Math.ceil(bh * scale));
        if (canvas.width !== pw || canvas.height !== ph) {
          canvas.width = pw;
          canvas.height = ph;
        }
        const ctx = canvas.getContext("2d")!;
        ctx.clearRect(0, 0, pw, ph);

        if (drawnFrac > 1e-4) {
          // Build cumulative arc lengths for exact draw-on trim
          const cum: { x: number; y: number; d: number }[] = [];
          let acc = 0;
          for (let i = 0; i < geo.points.length; i++) {
            const px = (geo.points[i].x - bx) * scale;
            const py = (geo.points[i].y - by) * scale;
            if (i > 0) acc += Math.hypot(px - cum[i - 1].x, py - cum[i - 1].y);
            cum.push({ x: px, y: py, d: acc });
          }
          const targetDist = drawnFrac * acc;
          ctx.save();
          ctx.strokeStyle = ink;
          ctx.lineWidth = thick * scale;
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          if (c.style === "dashes") {
            ctx.setLineDash([Math.max(4, thick * 3.4 * scale), Math.max(3, thick * 2.4 * scale)]);
            if (flowShift) ctx.lineDashOffset = -flowShift * scale;
          } else if (c.style === "dots") {
            ctx.setLineDash([Math.max(1.5, thick * 0.6 * scale), Math.max(3, thick * 2.2 * scale)]);
            if (flowShift) ctx.lineDashOffset = -flowShift * scale;
          }
          ctx.beginPath();
          ctx.moveTo(cum[0].x, cum[0].y);
          let tipX = cum[0].x;
          let tipY = cum[0].y;
          let prevX = cum[0].x;
          let prevY = cum[0].y;
          for (let i = 1; i < cum.length; i++) {
            if (cum[i].d <= targetDist) {
              ctx.lineTo(cum[i].x, cum[i].y);
              prevX = cum[i - 1].x;
              prevY = cum[i - 1].y;
              tipX = cum[i].x;
              tipY = cum[i].y;
            } else {
              const segLen = Math.max(1e-6, cum[i].d - cum[i - 1].d);
              const f = Math.max(0, Math.min(1, (targetDist - cum[i - 1].d) / segLen));
              prevX = cum[i - 1].x;
              prevY = cum[i - 1].y;
              tipX = cum[i - 1].x + (cum[i].x - cum[i - 1].x) * f;
              tipY = cum[i - 1].y + (cum[i].y - cum[i - 1].y) * f;
              ctx.lineTo(tipX, tipY);
              break;
            }
          }
          ctx.stroke();

          if (c.endArrow === "triangle" && drawnFrac > 0.12) {
            const ang = Math.atan2(tipY - prevY, tipX - prevX);
            const sz = arrowLen * scale;
            ctx.setLineDash([]);
            ctx.fillStyle = ink;
            ctx.beginPath();
            ctx.moveTo(tipX, tipY);
            ctx.lineTo(tipX - sz * Math.cos(ang - 0.44), tipY - sz * Math.sin(ang - 0.44));
            ctx.lineTo(tipX - sz * Math.cos(ang + 0.44), tipY - sz * Math.sin(ang + 0.44));
            ctx.closePath();
            ctx.fill();
          }
          ctx.restore();
        }

        const animated = s.moving || Boolean(c.flow) || this.offsets.size > 0;
        const shape = `${pw}x${ph}x${animated ? 0 : 1}`;
        if (g.path && g.path.shape === shape) {
          g.path.texture.needsUpdate = true;
          g.path.key = key;
        } else {
          g.path?.texture.dispose();
          const texture = canvasTexture(canvas);
          texture.generateMipmaps = !animated;
          texture.minFilter = animated ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
          this.renderer.initTexture(texture);
          g.path = { key, canvas, texture, mesh: g.path?.mesh ?? this.mesh(rasterMaterial()), shape };
        }
      }

      const m = g.path!;
      const u = m.mesh.material.uniforms;
      u.map.value = m.texture;
      u.texSize.value.set(m.canvas.width, m.canvas.height);
      u.useTint.value = 0;
      u.opacity.value = s.opacity * endA.opacity;
      u.blurPx.value = blurPx;
      const cw = m.canvas.width / scale;
      const ch = m.canvas.height / scale;
      const cx = bx + cw / 2;
      const cy = by + ch / 2;
      this.m4.makeTranslation(cx, cy, 0).multiply(this.tmp.makeScale(cw, ch, 1));
      m.mesh.matrix.copy(this.m4);
      m.mesh.matrixWorldNeedsUpdate = true;
      m.mesh.renderOrder = order++;
      m.mesh.visible = true;
      return order;
    }

    // Fast straight GPU line shader path
    if (g.path) g.path.mesh.visible = false;
    const a = endA.box;
    const b = endB.box;
    const ax = a.x + a.width / 2;
    const ay = a.y + a.height / 2;
    const bx = b.x + b.width / 2;
    const by = b.y + b.height / 2;
    const dx = bx - ax;
    const dy = by - ay;
    const dist = Math.hypot(dx, dy);
    if (dist < 1e-6) return hide();
    const ux = dx / dist;
    const uy = dy / dist;
    const edge = (box: { width: number; height: number }) =>
      Math.min(Math.abs(ux) > 1e-9 ? box.width / 2 / Math.abs(ux) : Infinity, Math.abs(uy) > 1e-9 ? box.height / 2 / Math.abs(uy) : Infinity);
    const start = edge(a) + c.gap;
    const end = dist - edge(b) - c.gap;
    const len = end - start;
    if (len <= 0) return hide();
    const scale = this.scale;
    const thick = Math.max(0.5, c.thickness);
    const margin = 2 / scale + thick;
    g.line ??= this.mesh(lineMaterial());
    const u = g.line.material.uniforms;
    setRgba(u.color.value, s.rgba, s.color ?? "#111111");
    u.opacity.value = s.opacity * Math.min(endA.opacity, endB.opacity);
    u.lenPx.value = len * scale;
    u.thick.value = thick * scale;
    u.margin.value = margin * scale;
    u.drawn.value = s.draw;
    u.lineStyle.value = c.style === "dots" ? 1 : c.style === "dashes" ? 2 : 0;
    u.period.value = thick * scale * (c.style === "dashes" ? 4 : c.rhythm ? 1.6 : 2.6);
    u.rhythm.value = c.style === "dots" ? c.rhythm ?? 0 : 0;
    u.flow.value = (c.flow ?? 0) * t * scale;
    const mx = ax + ux * (start + len / 2);
    const my = ay + uy * (start + len / 2);
    this.m4.makeTranslation(mx, my, 0).multiply(this.tmp.makeRotationZ(Math.atan2(uy, ux))).multiply(this.tmp.makeScale(len + 2 * margin, thick + 2 * margin, 1));
    g.line.matrix.copy(this.m4);
    g.line.matrixWorldNeedsUpdate = true;
    g.line.renderOrder = order++;
    g.line.visible = true;
    return order;
  }

  // A scene picture as a mipmapped texture, uploaded once per renderer (stageImages decodes it once
  // for all of them). Null while it isn't loaded - the box draws its fill.
  private readonly pictures = new Map<string, { texture: THREE.Texture; width: number; height: number }>();
  private pictureTexture(src: string | undefined): { texture: THREE.Texture; width: number; height: number } | null {
    if (!src) return null;
    const have = this.pictures.get(src);
    if (have) return have;
    const img = stageImage(src);
    if (!img) return null;
    const texture = new THREE.Texture(img.source);
    texture.colorSpace = THREE.NoColorSpace;
    texture.generateMipmaps = true;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.anisotropy = 4;
    texture.needsUpdate = true;
    this.renderer.initTexture(texture);
    const out = { texture, width: img.width, height: img.height };
    this.pictures.set(src, out);
    return out;
  }

  private hideText(g: ElementGfx): void {
    if (g.text) g.text.visible = false;
    if (g.glyphs) g.glyphs.mesh.visible = false;
  }

  private drawText(element: StageElement, s: SampledElement, g: ElementGfx, blurPx: number, order: number): number {
    const look = lookOf(element);
    const isShapeText = element.kind === "shape";
    const inkColor = isShapeText ? (look.color ?? autoShapeInk(s.color)) : s.color;
    const inkRgba = isShapeText ? undefined : s.rgba;
    const scale = this.scale;
    // A live value: laid out from cached advances and drawn from the atlas - no canvas, no upload.
    // Its letters stay on whole pixels while the element holds still, so digits read crisp.
    const live = s.live && !s.glyphs
      ? layoutLiveLine(element, s.text!, s.width, s.weightRuns).glyphs.map((gl) => {
          const snapped = !s.moving && !s.rotation && s.scale === 1 ? (Math.round((s.x + gl.x) * scale) - s.x * scale) / scale : gl.x;
          return { text: gl.text, weight: gl.weight, x: snapped, y: gl.y, width: gl.width, height: gl.height, opacity: 1, blur: 0, rgba: inkRgba, color: inkColor };
        })
      : null;
    const glyphList = s.glyphs ?? live;
    if (glyphList) {
      if (g.text) g.text.visible = false;
      const shared = this.atlasFor(this.atlasKey(element), element, glyphList.map((x) => atlasCellKey(x.text, x.weight)));
      const { atlas } = shared;
      const n = glyphList.length;
      if (!g.glyphs || g.glyphs.capacity < n) g.glyphs = this.glyphBatch(Math.max(n, 2 * (g.glyphs?.capacity ?? 16)), g.glyphs ?? undefined);
      const b = g.glyphs;
      const [rect, uv, tint, params] = b.staging;
      const changed = [false, false, false, false];
      // Writes v at i, noting whether attribute `a` changed.
      const put = (arr: Float32Array, a: number, i: number, v: number) => {
        if (arr[i] !== Math.fround(v)) {
          arr[i] = v;
          changed[a] = true;
        }
      };
      const tabular = !!look.tabularNums;
      const vAlign = look.verticalAlign ?? (isShapeText || look.backgroundColor ? "middle" : "top");
      let glyphYShift = 0;
      if (vAlign !== "top" && glyphList.length > 0) {
        const padY = look.paddingY ?? 0;
        let maxBottom = 0;
        for (const gl of glyphList) maxBottom = Math.max(maxBottom, gl.y + gl.height);
        const contentH = maxBottom + padY;
        glyphYShift = vAlign === "middle" ? (s.height - contentH) / 2 : s.height - contentH;
      }
      const fallback = new THREE.Vector4();
      setRgba(fallback, inkRgba, inkColor);
      let k = 0;
      for (const glyph of glyphList) {
        const cell = atlas.cells.get(atlasCellKey(glyph.text, glyph.weight));
        if (!cell) continue;
        // A tabular digit sits centred in its fixed room, as the raster draws it.
        const centre = tabular && /^[0-9]$/.test(glyph.text) ? (glyph.width - (cell.width - 2 * atlas.margin)) / 2 : 0;
        const r = k * 4;
        put(rect, 0, r, glyph.x + centre - atlas.margin);
        put(rect, 0, r + 1, glyph.y + glyphYShift - atlas.margin);
        put(rect, 0, r + 2, cell.width);
        put(rect, 0, r + 3, cell.height);
        put(uv, 1, r, cell.u0);
        put(uv, 1, r + 1, cell.v0);
        put(uv, 1, r + 2, cell.u1);
        put(uv, 1, r + 3, cell.v1);
        const c = glyph.rgba ?? [fallback.x, fallback.y, fallback.z, fallback.w];
        for (let j = 0; j < 4; j++) put(tint, 2, r + j, c[j]);
        put(params, 3, k * 2, glyph.opacity);
        put(params, 3, k * 2 + 1, blurPx + glyph.blur * scale);
        k++;
      }
      changed.forEach((c, i) => c && b.versions[i]++);
      this.commitGlyphs(b, k);
      const u = b.mesh.material.uniforms;
      u.map.value = shared.texture;
      u.texSize.value.set(atlas.canvas.width, atlas.canvas.height);
      u.boxSize.value.set(Math.max(1, s.width), Math.max(1, s.height));
      u.boxPx.value.set(Math.max(1, s.width * scale), Math.max(1, s.height * scale));
      u.opacity.value = s.opacity;
      if (look.splitColor?.enabled) {
        setRgba(u.splitColor.value, undefined, look.splitColor.color);
        u.splitParams.value.set(
          1,
          s.split ?? 0,
          ((look.splitColor.angle ?? 0) * Math.PI) / 180,
          (look.splitColor.halftone ?? 0) * scale
        );
      } else {
        u.splitParams.value.set(0, 0, 0, 0);
      }
      b.mesh.matrix.copy(this.elementMatrix(s));
      b.mesh.matrixWorldNeedsUpdate = true;
      b.mesh.renderOrder = order++;
      b.mesh.visible = k > 0;
      return order;
    }
    if (g.glyphs) g.glyphs.mesh.visible = false;

    const wrapWidth = s.wrapWidth ?? s.width;
    const key = this.rasterKey(element, s.text!, s.colorRuns, s.weightRuns, wrapWidth, inkColor);
    let raster = g.rasters.get(key);
    if (!raster) {
      // Not prepared: a text showing a live value, or one with part-colours whose base colour is
      // mid-change - redrawn into its one reused canvas.
      g.live = this.drawRaster(element, s.text!, s.colorRuns, s.weightRuns, wrapWidth, inkColor ?? "#000000", g.live ?? undefined);
      raster = g.live;
    }
    g.text ??= this.mesh(rasterMaterial());
    const u = g.text.material.uniforms;
    u.map.value = raster.texture;
    u.texSize.value.set(raster.canvas.width, raster.canvas.height);
    u.useTint.value = raster.tinted ? 1 : 0;
    if (raster.tinted) setRgba(u.tint.value, inkRgba, inkColor);
    u.opacity.value = s.opacity;
    u.blurPx.value = blurPx;
    if (look.splitColor?.enabled) {
      setRgba(u.splitColor.value, undefined, look.splitColor.color);
      u.splitParams.value.set(
        1,
        s.split ?? 0,
        ((look.splitColor.angle ?? 0) * Math.PI) / 180,
        (look.splitColor.halftone ?? 0) * scale
      );
    } else {
      u.splitParams.value.set(0, 0, 0, 0);
    }
    const margin = rasterMargin(element);
    const w = raster.canvas.width / scale;
    const h = raster.canvas.height / scale;
    const align = look.textAlign ?? (isShapeText ? "center" : "left");
    const vAlign = look.verticalAlign ?? (isShapeText || look.backgroundColor ? "middle" : "top");
    const layout = raster.layout;
    // The raster's own size (not the box's, which may be springing), aligned in the box.
    let x = (align === "center" ? (s.width - layout.width) / 2 : align === "right" ? s.width - layout.width : 0) - margin;
    let y =
      (vAlign === "middle"
        ? (s.height - layout.height) / 2
        : vAlign === "bottom"
          ? s.height - layout.height
          : 0) - margin;
    // At rest, straight and unscaled: land the raster on whole pixels so text stays crisp.
    if (!s.moving && !s.rotation && s.scale === 1) {
      x += (Math.round((s.x + x) * scale) - (s.x + x) * scale) / scale;
      y += (Math.round((s.y + y) * scale) - (s.y + y) * scale) / scale;
    }
    this.place(g.text, s, x, y, w, h, order++);
    return order;
  }

  private dropText(): void {
    for (const g of this.gfx.values()) {
      for (const r of g.rasters.values()) r.texture.dispose();
      g.rasters.clear();
      g.live?.texture.dispose();
      g.live = null;
    }
    for (const a of this.atlases.values()) a.texture.dispose();
    this.atlases.clear();
  }

  // The last frame rendered as GL holds it - rows bottom first, premultiplied - into `into` when it's
  // the right size (export reuses a few buffers rather than allocating 33 MB a 4K frame).
  readPixelsRaw(into?: Uint8Array): Uint8Array {
    const gl = this.renderer.getContext();
    const size = this.pxWidth * this.pxHeight * 4;
    const buf = into && into.length === size ? into : new Uint8Array(size);
    gl.readPixels(0, 0, this.pxWidth, this.pxHeight, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return buf;
  }

  // Starts reading the frame just drawn back without waiting for the GPU: the pixels land in a pixel
  // buffer behind a fence, and `ready()` says when they can be copied out without a stall. The
  // export keeps a few in flight and draws on meanwhile - a synchronous readPixels makes every frame
  // wait for the whole GPU, which on a busy machine was most of the frame's time.
  beginReadback(): { ready: () => boolean; read: (into?: Uint8Array) => Uint8Array; cancel: () => void } {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const size = this.pxWidth * this.pxHeight * 4;
    const pbo = gl.createBuffer();
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, size, gl.STREAM_READ);
    gl.readPixels(0, 0, this.pxWidth, this.pxHeight, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!;
    gl.flush();
    let done = false;
    const release = () => {
      if (done) return;
      done = true;
      gl.deleteSync(sync);
      gl.deleteBuffer(pbo);
    };
    return {
      ready: () => done || gl.clientWaitSync(sync, 0, 0) !== gl.TIMEOUT_EXPIRED,
      read: (into?: Uint8Array) => {
        const buf = into && into.length === size ? into : new Uint8Array(size);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, buf);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        release();
        return buf;
      },
      cancel: release,
    };
  }

  get pixelSize(): { width: number; height: number } {
    return { width: this.pxWidth, height: this.pxHeight };
  }

  // The last frame rendered, as RGBA rows top to bottom (premultiplied alpha).
  readPixels(): Uint8Array {
    const gl = this.renderer.getContext();
    const w = this.pxWidth;
    const h = this.pxHeight;
    const buf = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    // GL reads bottom row first.
    const row = w * 4;
    const tmp = new Uint8Array(row);
    for (let y = 0; y < h >> 1; y++) {
      const a = y * row;
      const b = (h - 1 - y) * row;
      tmp.set(buf.subarray(a, a + row));
      buf.copyWithin(a, b, b + row);
      buf.set(tmp, b);
    }
    return buf;
  }

  private disposeGfx(g: ElementGfx): void {
    for (const r of g.rasters.values()) r.texture.dispose();
    g.live?.texture.dispose();
    g.icon?.texture.dispose();
    g.math?.texture.dispose();
    g.graph?.texture.dispose();
    g.path?.texture.dispose();
    g.device?.texture.dispose();
    (g.box?.material.uniforms.vertTex?.value as THREE.Texture | undefined)?.dispose();
    (g.shockwave?.material.uniforms.vertTex?.value as THREE.Texture | undefined)?.dispose();
    (g.lightSpill?.material.uniforms.vertTex?.value as THREE.Texture | undefined)?.dispose();
    for (const m of [g.box, g.text, g.glyphs?.mesh, g.line, g.math?.mesh, g.graph?.mesh, g.path?.mesh, g.device?.mesh, g.shockwave, g.lightSpill]) {
      if (!m) continue;
      this.scene.remove(m);
      m.material.dispose();
    }
    for (const set of g.glyphs?.sets ?? []) set.geometry.dispose();
  }

  dispose(): void {
    this.dropText();
    for (const g of this.gfx.values()) this.disposeGfx(g);
    this.gfx.clear();
    for (const p of this.pictures.values()) p.texture.dispose();
    this.pictures.clear();
    (this.background.material.uniforms.vertTex?.value as THREE.Texture | undefined)?.dispose();
    this.background.material.dispose();
    this.rtPrev?.dispose();
    this.rtCurr?.dispose();
    this.transitionQuad?.material.dispose();
    this.quad.dispose();
    this.renderer.dispose();
  }
}
