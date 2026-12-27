  // components/video/GradeCanvas.tsx
//
// Multi-Pass 60 fps WebGL2 Cinema Color & Relighting Compositor:
//   - Pass 1 (Main Cinema Pass):
//       Gate Weave -> 3D LUT (Wide-Gamut ACEScct CST + Primary/Log Wheels + RGB/HSL Curves +
//       Print Film Stock + Subtractive Density + Split Tone) -> Clip-Locked CLEAN Auto-Normalize ->
//       Subject vs. Room Dual Grading (powered by synced GPU RVM MagicMask video matte) ->
//       Halo-Free Room Bokeh -> Window-Pane Gobo -> Practical Room Lamp + Subject Spill ->
//       Dual Neon Wash -> Selective Color Pop -> Matte-Shift Dual Rim Lights (thin-limb safe) ->
//       Spatial Power Windows & Outside Node Inversion.
//   - Pass 2 (Half-Res Separable Blur FBOs):
//       Wide-radius Halation (thresholded warm highlight scatter) & Pro-Mist Bloom/Haze diffusion.
//   - Pass 3 (Final Cinema Composite & Monitoring):
//       Black Lift + Halation + Bloom + Luma-Weighted Animated Film Grain + Optical Vignette +
//       Preview-only Monitoring Overlays (Split-Screen Wipe vs. Original/Still, False Color IRE,
//       95% Zebras, Qualifier/Window Highlight Matte).
//
// Fast path: When a clip only has a standard 3D LUT (no cinema relight/optics/windows/monitoring),
// Pass 2 FBOs are skipped automatically for near-zero GPU cost.

import React, { useEffect, useRef, useState } from "react";
import { convertFileSrc } from "@tauri-apps/api/core";
import { GRADE_BYPASS_EVENT } from "../docker/ColorGradeControls";
import { hasSpatialCinemaGrade, type Lut3D } from "../../utils/colorGrade";
import type { ClipGrade } from "../../utils/videoEditTypes";
import { hasSpatialProNodes } from "../../editor/studio/proColorMath";
import {
  updateColorMonitorState,
  useColorMonitorState,
  type ColorMonitorState,
} from "../../editor/studio/colorMonitorBus";

interface GradeCanvasProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  lut: Lut3D | null;
  grade?: ClipGrade;
  /** Playback proxy resolution multiplier: 1 (Full), 0.5 (1/2), 0.25 (1/4). */
  resolutionScale?: number;
}

// Top-down UVs (y=0 at top, y=1 at bottom) for sampling DOM <video> / <img> textures
// and natural top-down lighting coordinates (e.g. Lamp Y = 0.30 near top of frame).
const VERTEX_SHADER = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// Standard OpenGL bottom-up UVs (y=0 at bottom, y=1 at top) for reading WebGL FBO textures
// in Pass 2 (blur) and Pass 3 (final composite) without double-flipping the image upside down.
const VERTEX_SHADER_FBO = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = vec2(aPos.x * 0.5 + 0.5, aPos.y * 0.5 + 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// Pass 1: Full Cinema Relight + 3D LUT + Subject/Room Split + Gobos + Lamps + Rim Lights + Power Window
const MAIN_PASS_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler3D;

in vec2 vUv;
uniform sampler2D uFrame;
uniform sampler3D uLut;
uniform sampler2D uMatte;
uniform float uHasLut;
uniform float uLutScale;
uniform float uLutOffset;
uniform float uHasMatte;
uniform vec2 uResolution;
uniform float uTime;
uniform float uGateWeavePx;

// CLEAN Auto-Normalize
uniform float uCleanEnabled;
uniform vec3 uCleanGain;
uniform float uCleanSat;
uniform float uCleanContrast;
uniform float uCleanRolloff;

// Subject / Room Split
uniform float uSplitEnabled;
uniform float uRoomBokeh;
// Subject branch: [greyMix, gamma, contrast, pivot], [offset, saturation, hasCurve, 0]
uniform vec4 uSubjP1;
uniform vec4 uSubjP2;
uniform vec3 uSubjTint;
uniform vec3 uSubjHiTint;
uniform float uSubjCurve[5];
// Room branch
uniform vec4 uRoomP1;
uniform vec4 uRoomP2;
uniform vec3 uRoomTint;
uniform vec3 uRoomShadowTint;
uniform float uRoomCurve[5];

// Window-Pane Gobo (Room only)
uniform float uGoboEnabled;
uniform vec4 uGoboGeom; // angleRad, paneW, paneH, gap
uniform vec4 uGoboStyle; // blur, insideMul, outsideMul, offsetX
uniform float uGoboOffsetY;

// Practical Room Lamp + Subject Spill
uniform float uLampEnabled;
uniform vec4 uLampPosRadInt; // x, y, radius, intensity
uniform vec3 uLampColor;
uniform vec4 uSpillPosRadAmt; // sx, sy, sRadius, sAmount
uniform vec3 uSpillMul;

// Dual Neon Wash
uniform float uNeonEnabled;
uniform vec3 uNeonLeft;
uniform vec3 uNeonRight;
uniform vec4 uNeonParams; // baseBoost, roomGain, subjectMix, subjectFloor

// Selective Color Pop ("Only the Pink")
uniform float uSelEnabled;
uniform vec4 uSelParams; // hueCenterDeg, hueWidthDeg, hueSoftDeg, satMin
uniform vec2 uSelBoostSkin; // satBoost, protectSkin

// Dual Rim Lights (Left & Right)
uniform float uRimLEnabled;
uniform vec3 uRimLColor;
uniform vec4 uRimLParams; // strength, shiftX, shiftY, blur
uniform float uRimLThin;

uniform float uRimREnabled;
uniform vec3 uRimRColor;
uniform vec4 uRimRParams; // strength, shiftX, shiftY, blur
uniform float uRimRThin;

// Spatial Power Window (active node + optional outside node)
uniform float uWinEnabled;
uniform vec4 uWinGeom; // cx, cy, rx, ry
uniform vec4 uWinProps; // shape(0=ellipse,1=rect,2=linear), rotRad, feather, invert
uniform vec4 uWinInGrade; // exposure, contrast, saturation, hasOutside
uniform vec3 uWinInTint;
uniform vec4 uWinOutGrade; // exposure, contrast, saturation, 0
uniform vec3 uWinOutTint;

// Qualifier / Window Highlight Overlay
uniform float uHighlightMode; // 0=off, 1=qualifier, 2=window
uniform vec4 uQualHueSat; // hueCenter, hueWidth, hueSoft, satMin
uniform vec4 uQualRange; // satMax, lumMin, lumMax, soft
uniform float uQualInvert;

out vec4 outColor;

float luma709(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

vec3 rgbToHslDeg(vec3 rgb) {
  vec3 c = clamp(rgb, 0.0, 1.0);
  float mx = max(c.r, max(c.g, c.b));
  float mn = min(c.r, min(c.g, c.b));
  float l = 0.5 * (mx + mn);
  float d = mx - mn;
  if (d < 1e-5) return vec3(0.0, 0.0, l);
  float s = l > 0.5 ? d / max(1e-5, 2.0 - mx - mn) : d / max(1e-5, mx + mn);
  float h = 0.0;
  if (abs(mx - c.r) < 1e-5) h = ((c.g - c.b) / d + (c.g < c.b ? 6.0 : 0.0)) * 60.0;
  else if (abs(mx - c.g) < 1e-5) h = ((c.b - c.r) / d + 2.0) * 60.0;
  else h = ((c.r - c.g) / d + 4.0) * 60.0;
  return vec3(mod(h + 360.0, 360.0), s, l);
}

float softHighlightRoll(float v, float thresh) {
  if (v <= thresh) return max(0.0, v);
  float headroom = max(0.05, 1.0 - thresh);
  float x = (v - thresh) / headroom;
  // Smooth rational shoulder (matches tanh behavior closely and fast)
  return thresh + headroom * (x / (1.0 + x));
}

vec3 applyClean(vec3 c) {
  if (uCleanEnabled < 0.5) return c;
  vec3 v = c * uCleanGain;
  float y = luma709(v);
  v = mix(vec3(y), v, uCleanSat);
  v = (v - 0.45) * uCleanContrast + 0.45;
  v = vec3(
    softHighlightRoll(v.r, uCleanRolloff),
    softHighlightRoll(v.g, uCleanRolloff),
    softHighlightRoll(v.b, uCleanRolloff)
  );
  return clamp(v, 0.0, 1.0);
}

vec3 sampleBaseColor(vec2 uv) {
  vec3 c = clamp(texture(uFrame, clamp(uv, 0.0, 1.0)).rgb, 0.0, 1.0);
  if (uHasLut > 0.5) {
    c = texture(uLut, c * uLutScale + uLutOffset).rgb;
  }
  return applyClean(c);
}

float sampleMatteRaw(vec2 uv) {
  vec2 cuv = clamp(uv, 0.0, 1.0);
  if (uHasMatte > 0.5) {
    // RVM cutout video stores alpha in .a (webm/mov alpha) or luma if grayscale matte
    vec4 m = texture(uMatte, cuv);
    return clamp(m.a, 0.0, 1.0);
  }
  // Intelligent soft center-portrait fallback when AI matte has not been generated yet
  vec2 d = (cuv - vec2(0.5, 0.62)) / vec2(0.28, 0.46);
  float dist = length(d);
  return clamp(1.0 - smoothstep(0.62, 1.15, dist), 0.0, 1.0);
}

float evalCurve5(float y, float c0, float c1, float c2, float c3, float c4) {
  float t = clamp(y, 0.0, 1.0) * 4.0;
  if (t < 1.0) return mix(c0, c1, smoothstep(0.0, 1.0, t));
  if (t < 2.0) return mix(c1, c2, smoothstep(0.0, 1.0, t - 1.0));
  if (t < 3.0) return mix(c2, c3, smoothstep(0.0, 1.0, t - 2.0));
  return mix(c3, c4, smoothstep(0.0, 1.0, t - 3.0));
}

vec3 applyBranch(
  vec3 c,
  vec4 p1,
  vec4 p2,
  vec3 tint,
  vec3 shadowTint,
  vec3 hiTint,
  float k0, float k1, float k2, float k3, float k4
) {
  float grey = luma709(c);
  vec3 v = mix(c, vec3(grey), p1.x);
  if (abs(p1.y - 1.0) > 1e-3) {
    v = pow(max(v, vec3(0.0)), vec3(p1.y));
  }
  if (abs(p1.z - 1.0) > 1e-3) {
    v = (v - p1.w) * p1.z + p1.w;
  }
  v += p2.x;
  if (p2.z > 0.5) {
    float y = luma709(clamp(v, 0.0, 1.0));
    v += evalCurve5(y, k0, k1, k2, k3, k4);
  }
  if (abs(p2.y - 1.0) > 1e-3) {
    float y = luma709(v);
    v = mix(vec3(y), v, p2.y);
  }
  v *= tint;
  float y2 = luma709(clamp(v, 0.0, 1.0));
  v += shadowTint * (1.0 - y2) * (1.0 - y2);
  float hiW = smoothstep(0.5, 0.95, y2);
  v *= mix(vec3(1.0), hiTint, hiW);
  return clamp(v, 0.0, 1.0);
}

float computeRimEdge(vec2 uv, float sideSign, vec4 params, float thinProtect) {
  // sideSign = +1 for Right rim (shift copy LEFT), -1 for Left rim (shift copy RIGHT)
  float shiftX = params.y * sideSign;
  float shiftY = params.z;
  float blurR = max(0.0005, params.w);
  float mCenter = sampleMatteRaw(uv);

  // 5-tap blur of (matte - shiftedMatte) strictly inside the subject
  float acc = 0.0;
  vec2 offsets[5] = vec2[5](
    vec2(0.0, 0.0),
    vec2(blurR, 0.0),
    vec2(-blurR, 0.0),
    vec2(0.0, blurR * (uResolution.x / max(1.0, uResolution.y))),
    vec2(0.0, -blurR * (uResolution.x / max(1.0, uResolution.y)))
  );
  for (int i = 0; i < 5; i++) {
    vec2 p = uv + offsets[i];
    float m0 = sampleMatteRaw(p);
    float mShift = sampleMatteRaw(p + vec2(-shiftX, shiftY));
    acc += max(0.0, m0 - mShift);
  }
  float edge = (acc / 5.0) * smoothstep(0.15, 0.75, mCenter);

  // Thin-limb protection (e.g. raised finger): measure interior depth 2.5x inward from edge
  float innerDepth = sampleMatteRaw(uv + vec2(-shiftX * 2.6, 0.0)) *
                     sampleMatteRaw(uv + vec2(-shiftX * 1.4, 0.0));
  float thinScale = mix(1.0 - thinProtect * 0.67, 1.0, smoothstep(0.2, 0.85, innerDepth));
  return edge * thinScale * params.x;
}

float evalPowerWindow(vec2 uv) {
  float cosR = cos(uWinProps.y);
  float sinR = sin(uWinProps.y);
  vec2 o = uv - uWinGeom.xy;
  vec2 rot = vec2(o.x * cosR + o.y * sinR, -o.x * sinR + o.y * cosR);
  float f = clamp(uWinProps.z, 0.002, 1.0);
  float a = 1.0;
  if (uWinProps.x > 1.5) {
    float span = max(0.02, uWinGeom.w * f * 2.0);
    a = clamp(0.5 - rot.y / span, 0.0, 1.0);
  } else {
    vec2 d = rot / max(vec2(1e-4), uWinGeom.zw);
    float dist = uWinProps.x > 0.5 ? max(abs(d.x), abs(d.y)) : length(d);
    a = clamp(1.0 - clamp((dist - (1.0 - f)) / f, 0.0, 1.0), 0.0, 1.0);
  }
  return uWinProps.w > 0.5 ? 1.0 - a : a;
}

vec3 applySimpleWindowGrade(vec3 c, vec4 params, vec3 tint) {
  vec3 v = c * pow(2.0, clamp(params.x, -3.0, 3.0)) * tint;
  v = (v - 0.45) * params.y + 0.45;
  float y = luma709(v);
  v = mix(vec3(y), v, params.z);
  return clamp(v, 0.0, 1.0);
}

void main() {
  // Subtle organic projector gate weave drift
  vec2 uv = vUv;
  if (uGateWeavePx > 0.01) {
    float dx = (sin(uTime * 4.7) * 0.6 + sin(uTime * 11.3) * 0.4) * (uGateWeavePx / max(1.0, uResolution.x));
    float dy = (cos(uTime * 3.9) * 0.6 + sin(uTime * 9.7) * 0.4) * (uGateWeavePx / max(1.0, uResolution.y));
    uv = clamp(uv + vec2(dx, dy), 0.001, 0.999);
  }

  vec3 clean = sampleBaseColor(uv);
  vec3 result = clean;
  float aspect = uResolution.x / max(1.0, uResolution.y);

  if (uSplitEnabled > 0.5 || uLampEnabled > 0.5 || uNeonEnabled > 0.5 || uGoboEnabled > 0.5 || uSelEnabled > 0.5 || uRimLEnabled > 0.5 || uRimREnabled > 0.5) {
    float matte = sampleMatteRaw(uv);

    // Halo-free Room Bokeh Blur (excludes subject pixels from blur kernel!)
    vec3 roomBase = clean;
    if (uRoomBokeh > 0.0001 && matte < 0.98) {
      float rx = uRoomBokeh;
      float ry = uRoomBokeh * aspect;
      vec3 sumC = clean * (1.0 - matte) * 1.5;
      float sumW = (1.0 - matte) * 1.5;
      const float PI2 = 6.2831853;
      for (int i = 0; i < 8; i++) {
        float ang = float(i) * (PI2 / 8.0);
        vec2 off = vec2(cos(ang) * rx, sin(ang) * ry);
        vec2 su = clamp(uv + off, 0.0, 1.0);
        float w = max(0.0, 1.0 - sampleMatteRaw(su));
        sumC += sampleBaseColor(su) * w;
        sumW += w;
      }
      if (sumW > 0.01) roomBase = sumC / sumW;
    }

    vec3 subjCol = uSplitEnabled > 0.5
      ? applyBranch(clean, uSubjP1, uSubjP2, uSubjTint, vec3(0.0), uSubjHiTint, uSubjCurve[0], uSubjCurve[1], uSubjCurve[2], uSubjCurve[3], uSubjCurve[4])
      : clean;
    vec3 roomCol = uSplitEnabled > 0.5
      ? applyBranch(roomBase, uRoomP1, uRoomP2, uRoomTint, uRoomShadowTint, vec3(1.0), uRoomCurve[0], uRoomCurve[1], uRoomCurve[2], uRoomCurve[3], uRoomCurve[4])
      : roomBase;

    // Dual-color Neon Wash (Pink left -> Blue right, etc.)
    if (uNeonEnabled > 0.5) {
      vec3 lightCol = mix(uNeonLeft, uNeonRight, uv.x) + uNeonParams.x;
      roomCol = clamp(roomCol * lightCol * uNeonParams.y, 0.0, 1.0);
      subjCol = clamp(subjCol * (lightCol * uNeonParams.z + uNeonParams.w), 0.0, 1.0);
    }

    // Tilted Window-Pane Gobo Shadows (Room only)
    if (uGoboEnabled > 0.5) {
      float ca = cos(uGoboGeom.x);
      float sa = sin(uGoboGeom.x);
      vec2 p = vec2((uv.x - uGoboStyle.w) * aspect, uv.y - uGoboOffsetY);
      vec2 rp = vec2(p.x * ca - p.y * sa, p.x * sa + p.y * ca);
      float cellW = max(0.04, uGoboGeom.y * (1.0 + uGoboGeom.w));
      float cellH = max(0.04, uGoboGeom.z * (1.0 + uGoboGeom.w));
      vec2 f = vec2(fract(rp.x / cellW), fract(rp.y / cellH));
      float halfGapX = clamp(uGoboGeom.w * 0.45, 0.02, 0.35);
      float halfGapY = clamp(uGoboGeom.w * 0.45, 0.02, 0.35);
      float b = max(0.005, uGoboStyle.x * 3.0);
      float inX = smoothstep(halfGapX - b, halfGapX + b, f.x) * (1.0 - smoothstep(1.0 - halfGapX - b, 1.0 - halfGapX + b, f.x));
      float inY = smoothstep(halfGapY - b, halfGapY + b, f.y) * (1.0 - smoothstep(1.0 - halfGapY - b, 1.0 - halfGapY + b, f.y));
      float paneMask = clamp(inX * inY, 0.0, 1.0);
      roomCol = clamp(roomCol * mix(uGoboStyle.z, uGoboStyle.y, paneMask), 0.0, 1.0);
    }

    // Practical Room Lamp + Warm Subject Spill
    if (uLampEnabled > 0.5) {
      vec2 dRoom = vec2((uv.x - uLampPosRadInt.x) * aspect, uv.y - uLampPosRadInt.y);
      float rRoom = max(0.02, uLampPosRadInt.z * max(1.0, aspect));
      float gRoom = exp(-dot(dRoom, dRoom) / (rRoom * rRoom));
      roomCol = clamp(roomCol + uLampColor * uLampPosRadInt.w * gRoom, 0.0, 1.0);

      if (uSpillPosRadAmt.w > 0.001) {
        vec2 dSub = vec2((uv.x - uSpillPosRadAmt.x) * aspect, uv.y - uSpillPosRadAmt.y);
        float rSub = max(0.02, uSpillPosRadAmt.z * max(1.0, aspect));
        float gSub = exp(-dot(dSub, dSub) / (rSub * rSub)) * uSpillPosRadAmt.w;
        subjCol = clamp(subjCol * mix(vec3(1.0), uSpillMul, gSub), 0.0, 1.0);
      }
    }

    // Composite subject over room with clean matte
    result = mix(roomCol, subjCol, matte);

    // Selective Color Pop ("Only the Pink")
    if (uSelEnabled > 0.5) {
      vec3 hsl = rgbToHslDeg(clean);
      float dh = abs(hsl.x - uSelParams.x);
      dh = min(dh, 360.0 - dh);
      float hMask = 1.0 - smoothstep(uSelParams.y, uSelParams.y + max(1.0, uSelParams.z), dh);
      float sMask = smoothstep(uSelParams.w, uSelParams.w + 0.12, hsl.y);
      float lMask = smoothstep(0.06, 0.16, hsl.z) * (1.0 - smoothstep(0.88, 0.97, hsl.z));
      float skinSuppress = 1.0;
      if (uSelBoostSkin.y > 0.5) {
        float dSkin = abs(hsl.x - 22.0);
        dSkin = min(dSkin, 360.0 - dSkin);
        float isSkin = (1.0 - smoothstep(14.0, 26.0, dSkin)) * (1.0 - smoothstep(0.45, 0.65, hsl.y));
        skinSuppress = 1.0 - isSkin;
      }
      float popMask = clamp(hMask * sMask * lMask * skinSuppress * smoothstep(0.15, 0.65, matte), 0.0, 1.0);
      float cy = luma709(clean);
      vec3 vivid = clamp(mix(vec3(cy), clean, uSelBoostSkin.x), 0.0, 1.0);
      result = mix(result, vivid, popMask);
    }

    // Dual Synthetic Rim / Edge Lights (strictly inside subject silhouette)
    if (uRimREnabled > 0.5) {
      float edgeR = computeRimEdge(uv, 1.0, uRimRParams, uRimRThin);
      result = clamp(result + uRimRColor * edgeR, 0.0, 1.0);
    }
    if (uRimLEnabled > 0.5) {
      float edgeL = computeRimEdge(uv, -1.0, uRimLParams, uRimLThin);
      result = clamp(result + uRimLColor * edgeL, 0.0, 1.0);
    }
  }

  // Spatial Power Window (+ Optional Outside Node Inversion)
  if (uWinEnabled > 0.5) {
    float wm = evalPowerWindow(uv);
    vec3 inCol = applySimpleWindowGrade(result, uWinInGrade, uWinInTint);
    vec3 cur = mix(result, inCol, wm);
    if (uWinInGrade.w > 0.5) {
      vec3 outCol = applySimpleWindowGrade(cur, uWinOutGrade, uWinOutTint);
      cur = mix(cur, outCol, 1.0 - wm);
    }
    result = cur;
  }

  // Preview-only Qualifier / Power Window Highlight Matte View
  if (uHighlightMode > 0.5) {
    float hm = 1.0;
    if (uHighlightMode < 1.5) {
      vec3 hsl = rgbToHslDeg(clean);
      float dh = abs(hsl.x - uQualHueSat.x);
      dh = min(dh, 360.0 - dh);
      float ha = 1.0 - smoothstep(uQualHueSat.y, uQualHueSat.y + max(1.0, uQualHueSat.z), dh);
      float sf = max(0.01, uQualRange.w);
      float sa = smoothstep(uQualHueSat.w - sf, uQualHueSat.w, hsl.y) * (1.0 - smoothstep(uQualRange.x, uQualRange.x + sf, hsl.y));
      float la = smoothstep(uQualRange.y - sf, uQualRange.y, hsl.z) * (1.0 - smoothstep(uQualRange.z, uQualRange.z + sf, hsl.z));
      hm = clamp(ha * sa * la, 0.0, 1.0);
      if (uQualInvert > 0.5) hm = 1.0 - hm;
    } else if (uWinEnabled > 0.5) {
      hm = evalPowerWindow(uv);
    }
    result = mix(vec3(0.18), result, hm);
  }

  outColor = vec4(clamp(result, 0.0, 1.0), 1.0);
}`;

// Pass 2: Separable 9-tap Gaussian Blur for Halation & Bloom highlights
const BLUR_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uDir;
uniform float uExtractThresh; // >= 0 on first pass to extract highlights, < 0 on second pass
out vec4 outColor;

vec3 sampleSrc(vec2 uv) {
  vec3 c = texture(uTex, clamp(uv, 0.0, 1.0)).rgb;
  if (uExtractThresh >= 0.0) {
    return max(vec3(0.0), c - vec3(uExtractThresh));
  }
  return c;
}

void main() {
  const float w0 = 0.204164;
  const float w1 = 0.180174;
  const float w2 = 0.123832;
  const float w3 = 0.066282;
  const float w4 = 0.027631;
  vec3 sum = sampleSrc(vUv) * w0;
  sum += (sampleSrc(vUv + uDir * 1.0) + sampleSrc(vUv - uDir * 1.0)) * w1;
  sum += (sampleSrc(vUv + uDir * 2.0) + sampleSrc(vUv - uDir * 2.0)) * w2;
  sum += (sampleSrc(vUv + uDir * 3.0) + sampleSrc(vUv - uDir * 3.0)) * w3;
  sum += (sampleSrc(vUv + uDir * 4.0) + sampleSrc(vUv - uDir * 4.0)) * w4;
  outColor = vec4(sum, 1.0);
}`;

// Pass 3: Final Cinema Composite (Black Lift, Halation, Bloom, Grain, Vignette) + Monitoring Overlays
const COMPOSITE_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uMainTex;
uniform sampler2D uHalationTex;
uniform sampler2D uBloomTex;
uniform sampler2D uOrigTex;
uniform sampler2D uStillTex;

uniform vec3 uBlackLift;
uniform float uHalationOn;
uniform vec3 uHalationColor;
uniform float uHalationStrength;
uniform float uBloomOn;
uniform vec3 uBloomColor;
uniform float uBloomStrength;
uniform float uGrainAmount;
uniform float uGrainSize;
uniform float uVignetteAmount;
uniform float uVignetteFeather;
uniform vec2 uResolution;
uniform float uTime;

// Monitoring overlays (preview only)
uniform float uWipeEnabled;
uniform float uWipeX;
uniform float uHasStill;
uniform float uMonitorOverlay; // 0=none, 1=false-color, 2=zebras

out vec4 outColor;

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

vec3 falseColorIre(float y) {
  if (y < 0.05) return vec3(0.38, 0.08, 0.65);      // Crushed blacks (Purple)
  if (y < 0.16) return vec3(0.08, 0.28, 0.88);      // Deep shadows (Blue)
  if (y < 0.38) return vec3(0.22, 0.56, 0.68);      // Shadows (Teal)
  if (y < 0.50) return vec3(0.20, 0.78, 0.32);      // Middle Grey 40-50 IRE (Green)
  if (y < 0.66) return vec3(0.95, 0.58, 0.72);      // Skin-tone IRE 52-66 (Pink)
  if (y < 0.80) return vec3(0.55, 0.55, 0.58);      // Upper midtones (Neutral grey)
  if (y < 0.94) return vec3(0.96, 0.82, 0.14);      // Bright highlights (Yellow)
  return vec3(0.96, 0.14, 0.12);                    // Clipped >94 IRE (Red)
}

void main() {
  vec3 c = texture(uMainTex, vUv).rgb;

  // Lifted film black floor
  c = c + uBlackLift * (1.0 - c * 0.5);

  // Halation (warm highlight scatter)
  if (uHalationOn > 0.5) {
    vec3 hal = texture(uHalationTex, vUv).rgb;
    c += hal * uHalationColor * uHalationStrength;
  }

  // Pro-Mist Bloom / Soft Haze
  if (uBloomOn > 0.5) {
    vec3 bl = texture(uBloomTex, vUv).rgb;
    c += bl * uBloomColor * uBloomStrength;
  }

  // Organic per-frame silver-halide film grain (luma-weighted: richer in midtones/shadows)
  if (uGrainAmount > 0.0002) {
    vec2 cell = floor(vUv * uResolution / max(0.5, uGrainSize));
    float frameSeed = fract(uTime * 23.976);
    float n1 = hash12(cell + vec2(frameSeed * 137.3, frameSeed * 293.7));
    float n2 = hash12(cell * 0.5 + vec2(frameSeed * 419.1, frameSeed * 83.9));
    float grain = ((n1 * 0.65 + n2 * 0.35) - 0.5) * 2.0;
    float y = dot(clamp(c, 0.0, 1.0), vec3(0.2126, 0.7152, 0.0722));
    float lumaWeight = 0.3 + 0.7 * (4.0 * y * (1.0 - y));
    c += vec3(grain * uGrainAmount * lumaWeight);
  }

  // Smooth optical corner vignette
  if (uVignetteAmount > 0.0005) {
    vec2 p = (vUv - 0.5) * 2.0;
    float dist = length(p);
    float vig = 1.0 - uVignetteAmount * smoothstep(max(0.15, 1.25 - uVignetteFeather), 1.48, dist);
    c *= vig;
  }

  c = clamp(c, 0.0, 1.0);

  // Split-Screen Wipe Compare (Left = Original or Grabbed Still, Right = Live Graded).
  // Note: uOrigTex & uStillTex are DOM textures (top-down), whereas uMainTex is an FBO (bottom-up).
  if (uWipeEnabled > 0.5 && vUv.x < uWipeX) {
    vec2 domUv = vec2(vUv.x, 1.0 - vUv.y);
    c = uHasStill > 0.5 ? texture(uStillTex, domUv).rgb : texture(uOrigTex, domUv).rgb;
  }

  // Monitoring Overlays (False Color IRE / 95% Zebras)
  if (uMonitorOverlay > 0.5 && uMonitorOverlay < 1.5) {
    float y = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = falseColorIre(y);
  } else if (uMonitorOverlay > 1.5) {
    float peak = max(c.r, max(c.g, c.b));
    if (peak > 0.94) {
      float stripe = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y + uTime * 36.0) / 10.0));
      c = mix(c, vec3(stripe), 0.75);
    }
  }

  // Crisp split-screen divider line
  if (uWipeEnabled > 0.5 && abs(vUv.x - uWipeX) < 1.5 / max(1.0, uResolution.x)) {
    c = vec3(1.0, 1.0, 1.0);
  }

  outColor = vec4(c, 1.0);
}`;

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) ?? "shader compile failed");
  }
  return shader;
}

function linkProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const program = gl.createProgram()!;
  gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vsSrc));
  gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw new Error(gl.getProgramInfoLog(program) ?? "program link failed");
  }
  return program;
}

function create2DTex(gl: WebGL2RenderingContext): WebGLTexture {
  const tex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tex;
}

interface FboTarget {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  w: number;
  h: number;
}

function createFboTarget(gl: WebGL2RenderingContext): FboTarget {
  const fbo = gl.createFramebuffer()!;
  const tex = create2DTex(gl);
  return { fbo, tex, w: 0, h: 0 };
}

function ensureFboSize(gl: WebGL2RenderingContext, target: FboTarget, w: number, h: number) {
  if (target.w === w && target.h === h) return;
  target.w = w;
  target.h = h;
  gl.bindTexture(gl.TEXTURE_2D, target.tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target.tex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

interface GlState {
  gl: WebGL2RenderingContext;
  quadVbo: WebGLBuffer;
  mainProg: WebGLProgram;
  blurProg: WebGLProgram;
  compProg: WebGLProgram;
  frameTex: WebGLTexture;
  lutTex: WebGLTexture;
  matteTex: WebGLTexture;
  stillTex: WebGLTexture;
  mainFbo: FboTarget;
  blurPingFbo: FboTarget;
  halFbo: FboTarget;
  bloomFbo: FboTarget;
  lutSize: number;
}

function initGl(canvas: HTMLCanvasElement): GlState | null {
  const gl = canvas.getContext("webgl2", {
    premultipliedAlpha: false,
    preserveDrawingBuffer: true,
    antialias: false,
  });
  if (!gl) return null;

  const mainProg = linkProgram(gl, VERTEX_SHADER, MAIN_PASS_FRAGMENT);
  const blurProg = linkProgram(gl, VERTEX_SHADER_FBO, BLUR_FRAGMENT);
  const compProg = linkProgram(gl, VERTEX_SHADER_FBO, COMPOSITE_FRAGMENT);

  const quadVbo = gl.createBuffer()!;
  gl.bindBuffer(gl.ARRAY_BUFFER, quadVbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  for (const prog of [mainProg, blurProg, compProg]) {
    const loc = gl.getAttribLocation(prog, "aPos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  }

  const frameTex = create2DTex(gl);
  const matteTex = create2DTex(gl);
  const stillTex = create2DTex(gl);

  // Seed 1x1 dummy textures so unbound samplers never emit WebGL warnings
  const whitePx = new Uint8Array([255, 255, 255, 255]);
  for (const t of [matteTex, stillTex]) {
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, whitePx);
  }

  const lutTex = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_3D, lutTex);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);

  return {
    gl,
    quadVbo,
    mainProg,
    blurProg,
    compProg,
    frameTex,
    lutTex,
    matteTex,
    stillTex,
    mainFbo: createFboTarget(gl),
    blurPingFbo: createFboTarget(gl),
    halFbo: createFboTarget(gl),
    bloomFbo: createFboTarget(gl),
    lutSize: 0,
  };
}

function u1f(gl: WebGL2RenderingContext, p: WebGLProgram, name: string, v: number) {
  const loc = gl.getUniformLocation(p, name);
  if (loc) gl.uniform1f(loc, v);
}
function u1i(gl: WebGL2RenderingContext, p: WebGLProgram, name: string, v: number) {
  const loc = gl.getUniformLocation(p, name);
  if (loc) gl.uniform1i(loc, v);
}
function u2f(gl: WebGL2RenderingContext, p: WebGLProgram, name: string, x: number, y: number) {
  const loc = gl.getUniformLocation(p, name);
  if (loc) gl.uniform2f(loc, x, y);
}
function u3f(gl: WebGL2RenderingContext, p: WebGLProgram, name: string, x: number, y: number, z: number) {
  const loc = gl.getUniformLocation(p, name);
  if (loc) gl.uniform3f(loc, x, y, z);
}
function u4f(gl: WebGL2RenderingContext, p: WebGLProgram, name: string, x: number, y: number, z: number, w: number) {
  const loc = gl.getUniformLocation(p, name);
  if (loc) gl.uniform4f(loc, x, y, z, w);
}

const GradeCanvas: React.FC<GradeCanvasProps> = ({ videoRef, lut, grade, resolutionScale = 1 }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const glRef = useRef<GlState | null>(null);
  const failedRef = useRef(false);
  const matteVideoRef = useRef<HTMLVideoElement | null>(null);
  const matteReadyRef = useRef(false);
  const stillImgRef = useRef<{ url: string; ready: boolean }>({ url: "", ready: false });
  const gradeRef = useRef<ClipGrade | undefined>(grade);
  gradeRef.current = grade;

  const monitor = useColorMonitorState();
  const monitorRef = useRef<ColorMonitorState>(monitor);
  monitorRef.current = monitor;

  const [bypass, setBypass] = useState(false);
  useEffect(() => {
    const onBypass = (e: Event) => setBypass(!!(e as CustomEvent<boolean>).detail);
    window.addEventListener(GRADE_BYPASS_EVENT, onBypass);
    return () => window.removeEventListener(GRADE_BYPASS_EVENT, onBypass);
  }, []);

  const hasCinema = hasSpatialCinemaGrade(grade);
  const hasSpatialWindows = hasSpatialProNodes(grade?.proGraph);
  const hasMonitor = monitor.overlayMode !== "none" || monitor.wipeEnabled;
  const active = (!!lut || hasCinema || hasSpatialWindows || hasMonitor) && !bypass;

  // Sync hidden RVM alpha matte video whenever `grade.cinema.subjectSplit.mattePath` is set
  const mattePath = grade?.cinema?.subjectSplit?.mattePath ?? null;
  useEffect(() => {
    matteReadyRef.current = false;
    if (!mattePath) {
      if (matteVideoRef.current) {
        matteVideoRef.current.pause();
        matteVideoRef.current.removeAttribute("src");
        matteVideoRef.current = null;
      }
      return;
    }
    const mv = document.createElement("video");
    mv.muted = true;
    mv.playsInline = true;
    mv.preload = "auto";
    mv.crossOrigin = "anonymous";
    mv.src = convertFileSrc(mattePath);
    mv.onloadeddata = () => {
      matteReadyRef.current = true;
    };
    matteVideoRef.current = mv;
    return () => {
      mv.pause();
      mv.removeAttribute("src");
      if (matteVideoRef.current === mv) matteVideoRef.current = null;
      matteReadyRef.current = false;
    };
  }, [mattePath]);

  // Upload grabbed still image texture for Split-Screen Wipe comparison
  useEffect(() => {
    const url = monitor.wipeStillDataUrl;
    if (!url) {
      stillImgRef.current = { url: "", ready: false };
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled || !glRef.current) return;
      const { gl, stillTex } = glRef.current;
      gl.bindTexture(gl.TEXTURE_2D, stillTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      stillImgRef.current = { url, ready: true };
    };
    img.src = url;
    return () => {
      cancelled = true;
    };
  }, [monitor.wipeStillDataUrl]);

  // Upload 3D LUT texture whenever `lut` changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!active || !canvas || failedRef.current) return;
    try {
      if (!glRef.current) glRef.current = initGl(canvas);
    } catch (err) {
      console.error("Color grade preview unavailable (WebGL2 setup failed):", err);
      failedRef.current = true;
      return;
    }
    const state = glRef.current;
    if (!state) return;
    if (lut) {
      const { gl } = state;
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_3D, state.lutTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, lut.size, lut.size, lut.size, 0, gl.RGB, gl.FLOAT, lut.data);
      state.lutSize = lut.size;
    } else {
      state.lutSize = 0;
    }
  }, [active, lut]);

  // Main render loop
  const renderKey = JSON.stringify({
    cinema: grade?.cinema ?? null,
    win: grade?.proGraph?.nodes.map((n) => ({
      id: n.id,
      kind: n.kind,
      en: n.enabled,
      w: n.window,
      q: n.qualifier,
      p: n.primary,
    })),
    monitor,
  });

  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!active || !video || !canvas || failedRef.current) return;
    try {
      if (!glRef.current) glRef.current = initGl(canvas);
    } catch (err) {
      console.error("WebGL2 init error:", err);
      failedRef.current = true;
      return;
    }

    const previousOpacity = video.style.opacity;
    video.style.opacity = "0";
    let raf = 0;
    let lastTime = -1;
    let lastLut: Lut3D | null = null;
    let lastKey = "";

    const drawFrame = () => {
      const state = glRef.current;
      if (!state) return;
      const boxL = `${video.offsetLeft}px`;
      const boxT = `${video.offsetTop}px`;
      const boxW = `${video.clientWidth}px`;
      const boxH = `${video.clientHeight}px`;
      if (canvas.style.left !== boxL) canvas.style.left = boxL;
      if (canvas.style.top !== boxT) canvas.style.top = boxT;
      if (canvas.style.width !== boxW) canvas.style.width = boxW;
      if (canvas.style.height !== boxH) canvas.style.height = boxH;
      canvas.style.transform = video.style.transform;
      canvas.style.transformOrigin = video.style.transformOrigin;
      canvas.style.clipPath = video.style.clipPath;
      canvas.style.filter = video.style.filter;

      if (video.readyState < 2 || video.videoWidth === 0) return;

      const resFactor = Math.max(0.25, Math.min(1, resolutionScale));
      const maxDim = Math.max(240, Math.round(1920 * resFactor));
      const scale = Math.min(resFactor, maxDim / Math.max(video.videoWidth, video.videoHeight));
      const targetW = Math.max(2, Math.round(video.videoWidth * scale));
      const targetH = Math.max(2, Math.round(video.videoHeight * scale));
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
        lastTime = -1;
      }

      const g = gradeRef.current;
      const c = g?.cinema;
      const mon = monitorRef.current;
      const needsAnimTick =
        (c?.filmOptics?.grainAmount ?? 0) > 0.0002 ||
        (c?.filmOptics?.gateWeavePx ?? 0) > 0.01 ||
        mon.overlayMode === "zebras";

      if (!needsAnimTick && video.currentTime === lastTime && lastLut === lut && lastKey === renderKey) {
        return;
      }
      lastTime = video.currentTime;
      lastLut = lut;
      lastKey = renderKey;

      const { gl } = state;

      // Sync RVM matte video time to main video
      const mv = matteVideoRef.current;
      let hasLiveMatte = false;
      if (mv && matteReadyRef.current && mv.readyState >= 2) {
        if (Math.abs(mv.currentTime - video.currentTime) > 0.06) {
          try {
            mv.currentTime = video.currentTime;
          } catch {
            // Ignore transient seek lock
          }
        }
        if (!video.paused && mv.paused) {
          void mv.play().catch(() => {});
        } else if (video.paused && !mv.paused) {
          mv.pause();
        }
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, state.matteTex);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
        try {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mv);
          hasLiveMatte = true;
        } catch {
          hasLiveMatte = false;
        }
      }

      // Upload video frame texture
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, state.frameTex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
      } catch (err) {
        console.error("Color grade preview couldn't read video frame:", err);
        failedRef.current = true;
        video.style.opacity = previousOpacity;
        canvas.style.display = "none";
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
        return;
      }

      const optics = c?.filmOptics;
      const halOn = !!optics?.halationEnabled && (optics.halationStrength ?? 0) > 0.001;
      const bloomOn = !!optics?.bloomEnabled && (optics.bloomStrength ?? 0) > 0.001;
      const hasBlackLift = !!optics?.blackLiftRgb?.some((v) => Math.abs(v) > 1e-4);
      const needsComposite =
        halOn ||
        bloomOn ||
        hasBlackLift ||
        (optics?.grainAmount ?? 0) > 0.0002 ||
        (optics?.vignetteAmount ?? 0) > 0.0005 ||
        mon.wipeEnabled ||
        mon.overlayMode === "false-color" ||
        mon.overlayMode === "zebras";

      // ---- PASS 1: MAIN CINEMA PASS ----
      if (needsComposite) {
        ensureFboSize(gl, state.mainFbo, targetW, targetH);
        gl.bindFramebuffer(gl.FRAMEBUFFER, state.mainFbo.fbo);
      } else {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
      gl.viewport(0, 0, targetW, targetH);
      gl.useProgram(state.mainProg);
      gl.bindBuffer(gl.ARRAY_BUFFER, state.quadVbo);

      u1i(gl, state.mainProg, "uFrame", 0);
      u1i(gl, state.mainProg, "uLut", 1);
      u1i(gl, state.mainProg, "uMatte", 2);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, state.frameTex);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_3D, state.lutTex);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, state.matteTex);

      u1f(gl, state.mainProg, "uHasLut", state.lutSize > 1 ? 1 : 0);
      u1f(gl, state.mainProg, "uLutScale", state.lutSize > 1 ? (state.lutSize - 1) / state.lutSize : 1);
      u1f(gl, state.mainProg, "uLutOffset", state.lutSize > 1 ? 0.5 / state.lutSize : 0);
      u1f(gl, state.mainProg, "uHasMatte", hasLiveMatte ? 1 : 0);
      u2f(gl, state.mainProg, "uResolution", targetW, targetH);
      u1f(gl, state.mainProg, "uTime", video.currentTime || performance.now() * 0.001);
      u1f(gl, state.mainProg, "uGateWeavePx", optics?.gateWeavePx ?? 0);

      // CLEAN Auto-Normalize
      const clean = c?.autoClean;
      u1f(gl, state.mainProg, "uCleanEnabled", clean?.enabled ? 1 : 0);
      const cg = clean?.lockedGainRgb ?? [1, 1, 1];
      u3f(gl, state.mainProg, "uCleanGain", cg[0], cg[1], cg[2]);
      u1f(gl, state.mainProg, "uCleanSat", clean?.satBoost ?? 1.22);
      u1f(gl, state.mainProg, "uCleanContrast", clean?.contrast ?? 1.1);
      u1f(gl, state.mainProg, "uCleanRolloff", clean?.highlightRolloff ?? 0.8);

      // Subject / Room Split
      const split = c?.subjectSplit;
      u1f(gl, state.mainProg, "uSplitEnabled", split?.enabled ? 1 : 0);
      u1f(gl, state.mainProg, "uRoomBokeh", split?.enabled ? (split.roomBokeh ?? 0) : 0);
      const sb = split?.subject;
      const rb = split?.room;
      u4f(gl, state.mainProg, "uSubjP1", sb?.greyMix ?? 0, sb?.gamma ?? 1, sb?.contrast ?? 1, sb?.pivot ?? 0.45);
      u4f(gl, state.mainProg, "uSubjP2", sb?.offset ?? 0, sb?.saturation ?? 1, sb?.toneCurve ? 1 : 0, 0);
      u3f(gl, state.mainProg, "uSubjTint", sb?.tintRgb?.[0] ?? 1, sb?.tintRgb?.[1] ?? 1, sb?.tintRgb?.[2] ?? 1);
      u3f(gl, state.mainProg, "uSubjHiTint", sb?.highlightTintRgb?.[0] ?? 1, sb?.highlightTintRgb?.[1] ?? 1, sb?.highlightTintRgb?.[2] ?? 1);
      const scLoc = gl.getUniformLocation(state.mainProg, "uSubjCurve");
      if (scLoc) gl.uniform1fv(scLoc, sb?.toneCurve ?? [0, 0, 0, 0, 0]);

      u4f(gl, state.mainProg, "uRoomP1", rb?.greyMix ?? 0, rb?.gamma ?? 1, rb?.contrast ?? 1, rb?.pivot ?? 0.45);
      u4f(gl, state.mainProg, "uRoomP2", rb?.offset ?? 0, rb?.saturation ?? 1, rb?.toneCurve ? 1 : 0, 0);
      u3f(gl, state.mainProg, "uRoomTint", rb?.tintRgb?.[0] ?? 1, rb?.tintRgb?.[1] ?? 1, rb?.tintRgb?.[2] ?? 1);
      u3f(gl, state.mainProg, "uRoomShadowTint", rb?.shadowTintRgb?.[0] ?? 0, rb?.shadowTintRgb?.[1] ?? 0, rb?.shadowTintRgb?.[2] ?? 0);
      const rcLoc = gl.getUniformLocation(state.mainProg, "uRoomCurve");
      if (rcLoc) gl.uniform1fv(rcLoc, rb?.toneCurve ?? [0, 0, 0, 0, 0]);

      // Window-Pane Gobo
      const gobo = c?.roomLight?.windowGobo;
      u1f(gl, state.mainProg, "uGoboEnabled", gobo?.enabled ? 1 : 0);
      u4f(gl, state.mainProg, "uGoboGeom", ((gobo?.angleDeg ?? 18) * Math.PI) / 180, gobo?.paneW ?? 0.17, gobo?.paneH ?? 0.15, gobo?.gap ?? 0.14);
      u4f(gl, state.mainProg, "uGoboStyle", gobo?.blur ?? 0.012, gobo?.insideMul ?? 1.38, gobo?.outsideMul ?? 0.4, gobo?.offsetX ?? 0);
      u1f(gl, state.mainProg, "uGoboOffsetY", gobo?.offsetY ?? 0);

      // Practical Lamp + Subject Spill
      const lamp = c?.roomLight?.lamp;
      u1f(gl, state.mainProg, "uLampEnabled", lamp?.enabled ? 1 : 0);
      u4f(gl, state.mainProg, "uLampPosRadInt", lamp?.x ?? 0.84, lamp?.y ?? 0.3, lamp?.radius ?? 0.24, lamp?.intensity ?? 1);
      u3f(gl, state.mainProg, "uLampColor", lamp?.color?.[0] ?? 0.52, lamp?.color?.[1] ?? 0.29, lamp?.color?.[2] ?? 0.09);
      u4f(gl, state.mainProg, "uSpillPosRadAmt", lamp?.subjectSpillX ?? lamp?.x ?? 0.78, lamp?.subjectSpillY ?? lamp?.y ?? 0.39, lamp?.subjectSpillRadius ?? 0.32, lamp?.subjectSpill ?? 0);
      u3f(gl, state.mainProg, "uSpillMul", lamp?.subjectSpillMulRgb?.[0] ?? 1.62, lamp?.subjectSpillMulRgb?.[1] ?? 1.22, lamp?.subjectSpillMulRgb?.[2] ?? 1);

      // Dual Neon Wash
      const neon = c?.roomLight?.neonWash;
      u1f(gl, state.mainProg, "uNeonEnabled", neon?.enabled ? 1 : 0);
      u3f(gl, state.mainProg, "uNeonLeft", neon?.leftColor?.[0] ?? 1, neon?.leftColor?.[1] ?? 0.1, neon?.leftColor?.[2] ?? 0.52);
      u3f(gl, state.mainProg, "uNeonRight", neon?.rightColor?.[0] ?? 0.05, neon?.rightColor?.[1] ?? 0.62, neon?.rightColor?.[2] ?? 1);
      u4f(gl, state.mainProg, "uNeonParams", neon?.baseBoost ?? 0.05, neon?.roomGain ?? 1.05, neon?.subjectMix ?? 0.7, neon?.subjectFloor ?? 0.34);

      // Selective Color Pop
      const sel = c?.selectiveColor;
      u1f(gl, state.mainProg, "uSelEnabled", sel?.enabled ? 1 : 0);
      u4f(gl, state.mainProg, "uSelParams", sel?.hueCenterDeg ?? 335, sel?.hueWidthDeg ?? 28, sel?.hueSoftnessDeg ?? 14, sel?.satMin ?? 0.16);
      u2f(gl, state.mainProg, "uSelBoostSkin", sel?.satBoost ?? 1.7, sel?.protectSkin === false ? 0 : 1);

      // Dual Rim Lights
      const rimL = c?.rimLights?.left;
      u1f(gl, state.mainProg, "uRimLEnabled", rimL?.enabled ? 1 : 0);
      u3f(gl, state.mainProg, "uRimLColor", rimL?.color?.[0] ?? 0.18, rimL?.color?.[1] ?? 0.35, rimL?.color?.[2] ?? 0.7);
      u4f(gl, state.mainProg, "uRimLParams", rimL?.strength ?? 1, rimL?.shiftX ?? 0.009, rimL?.shiftY ?? 0.003, rimL?.blur ?? 0.0025);
      u1f(gl, state.mainProg, "uRimLThin", rimL?.thinProtect ?? 0.65);

      const rimR = c?.rimLights?.right;
      u1f(gl, state.mainProg, "uRimREnabled", rimR?.enabled ? 1 : 0);
      u3f(gl, state.mainProg, "uRimRColor", rimR?.color?.[0] ?? 0.95, rimR?.color?.[1] ?? 0.57, rimR?.color?.[2] ?? 0.21);
      u4f(gl, state.mainProg, "uRimRParams", rimR?.strength ?? 1, rimR?.shiftX ?? 0.009, rimR?.shiftY ?? 0.003, rimR?.blur ?? 0.0025);
      u1f(gl, state.mainProg, "uRimRThin", rimR?.thinProtect ?? 0.65);

      // Spatial Power Window (+ paired Outside node)
      const nodes = g?.proGraph?.nodes ?? [];
      const winNodeIdx = nodes.findIndex((n) => n.enabled && n.window?.enabled);
      const winNode = winNodeIdx >= 0 ? nodes[winNodeIdx] : null;
      const outNode =
        winNodeIdx >= 0
          ? nodes.slice(winNodeIdx + 1).find((n) => n.enabled && n.kind === "outside") ?? null
          : null;
      if (winNode?.window) {
        const w = winNode.window;
        u1f(gl, state.mainProg, "uWinEnabled", 1);
        u4f(gl, state.mainProg, "uWinGeom", w.cx, w.cy, w.rx, w.ry);
        u4f(
          gl,
          state.mainProg,
          "uWinProps",
          w.shape === "linear" ? 2 : w.shape === "rectangle" ? 1 : 0,
          ((w.rotationDeg ?? 0) * Math.PI) / 180,
          w.feather,
          w.invert ? 1 : 0
        );
        u4f(gl, state.mainProg, "uWinInGrade", winNode.primary.exposure, winNode.primary.contrast, winNode.primary.saturation, outNode ? 1 : 0);
        u3f(gl, state.mainProg, "uWinInTint", winNode.primary.gain[0], winNode.primary.gain[1], winNode.primary.gain[2]);
        u4f(gl, state.mainProg, "uWinOutGrade", outNode?.primary.exposure ?? 0, outNode?.primary.contrast ?? 1, outNode?.primary.saturation ?? 1, 0);
        u3f(gl, state.mainProg, "uWinOutTint", outNode?.primary.gain[0] ?? 1, outNode?.primary.gain[1] ?? 1, outNode?.primary.gain[2] ?? 1);
      } else {
        u1f(gl, state.mainProg, "uWinEnabled", 0);
      }

      // Highlight matte mode (for Qualifier / Window)
      const hlNode =
        mon.overlayMode === "highlight"
          ? nodes.find((n) => n.id === mon.highlightNodeId) ?? nodes.find((n) => n.qualifier?.enabled || n.window?.enabled) ?? null
          : null;
      if (hlNode?.qualifier?.enabled) {
        const q = hlNode.qualifier;
        u1f(gl, state.mainProg, "uHighlightMode", 1);
        u4f(gl, state.mainProg, "uQualHueSat", q.hueCenterDeg, q.hueWidthDeg, q.hueSoftnessDeg, q.satMin);
        u4f(gl, state.mainProg, "uQualRange", q.satMax, q.lumMin, q.lumMax, q.softness);
        u1f(gl, state.mainProg, "uQualInvert", q.invert ? 1 : 0);
      } else if (hlNode?.window?.enabled) {
        u1f(gl, state.mainProg, "uHighlightMode", 2);
      } else {
        u1f(gl, state.mainProg, "uHighlightMode", 0);
      }

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      if (!needsComposite) return;

      // ---- PASS 2: HALF-RES SEPARABLE BLUR FOR HALATION & BLOOM ----
      const halfW = Math.max(2, Math.floor(targetW / 2));
      const halfH = Math.max(2, Math.floor(targetH / 2));
      const runSeparableBlur = (target: FboTarget, thresh: number, radiusFrac: number) => {
        ensureFboSize(gl, state.blurPingFbo, halfW, halfH);
        ensureFboSize(gl, target, halfW, halfH);
        const longest = Math.max(targetW, targetH);
        const stepPx = Math.max(1, (radiusFrac * longest) / 4.0);
        const dx = stepPx / targetW;
        const dy = stepPx / targetH;

        gl.useProgram(state.blurProg);
        gl.viewport(0, 0, halfW, halfH);
        u1i(gl, state.blurProg, "uTex", 0);

        // Horizontal extract + blur
        gl.bindFramebuffer(gl.FRAMEBUFFER, state.blurPingFbo.fbo);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, state.mainFbo.tex);
        u2f(gl, state.blurProg, "uDir", dx, 0);
        u1f(gl, state.blurProg, "uExtractThresh", thresh);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

        // Vertical blur
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
        gl.bindTexture(gl.TEXTURE_2D, state.blurPingFbo.tex);
        u2f(gl, state.blurProg, "uDir", 0, dy);
        u1f(gl, state.blurProg, "uExtractThresh", -1);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      };

      if (halOn && optics) {
        runSeparableBlur(state.halFbo, optics.halationThreshold, optics.halationRadius);
      }
      if (bloomOn && optics) {
        runSeparableBlur(state.bloomFbo, optics.bloomThreshold, optics.bloomRadius);
      }

      // ---- PASS 3: FINAL CINEMA COMPOSITE + MONITORING OVERLAYS ----
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, targetW, targetH);
      gl.useProgram(state.compProg);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, state.mainFbo.tex);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, halOn ? state.halFbo.tex : state.mainFbo.tex);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, bloomOn ? state.bloomFbo.tex : state.mainFbo.tex);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, state.frameTex);
      gl.activeTexture(gl.TEXTURE4);
      gl.bindTexture(gl.TEXTURE_2D, state.stillTex);

      u1i(gl, state.compProg, "uMainTex", 0);
      u1i(gl, state.compProg, "uHalationTex", 1);
      u1i(gl, state.compProg, "uBloomTex", 2);
      u1i(gl, state.compProg, "uOrigTex", 3);
      u1i(gl, state.compProg, "uStillTex", 4);

      const bl = optics?.blackLiftRgb ?? [0, 0, 0];
      u3f(gl, state.compProg, "uBlackLift", bl[0], bl[1], bl[2]);
      u1f(gl, state.compProg, "uHalationOn", halOn ? 1 : 0);
      u3f(gl, state.compProg, "uHalationColor", optics?.halationColor?.[0] ?? 0.9, optics?.halationColor?.[1] ?? 0.4, optics?.halationColor?.[2] ?? 0.18);
      u1f(gl, state.compProg, "uHalationStrength", optics?.halationStrength ?? 0.85);
      u1f(gl, state.compProg, "uBloomOn", bloomOn ? 1 : 0);
      u3f(gl, state.compProg, "uBloomColor", optics?.bloomColor?.[0] ?? 0.4, optics?.bloomColor?.[1] ?? 0.31, optics?.bloomColor?.[2] ?? 0.36);
      u1f(gl, state.compProg, "uBloomStrength", optics?.bloomStrength ?? 0.65);
      u1f(gl, state.compProg, "uGrainAmount", optics?.grainAmount ?? 0);
      u1f(gl, state.compProg, "uGrainSize", optics?.grainSize ?? 1);
      u1f(gl, state.compProg, "uVignetteAmount", optics?.vignetteAmount ?? 0);
      u1f(gl, state.compProg, "uVignetteFeather", optics?.vignetteFeather ?? 0.55);
      u2f(gl, state.compProg, "uResolution", targetW, targetH);
      u1f(gl, state.compProg, "uTime", video.currentTime || performance.now() * 0.001);

      u1f(gl, state.compProg, "uWipeEnabled", mon.wipeEnabled ? 1 : 0);
      u1f(gl, state.compProg, "uWipeX", mon.wipeX);
      u1f(gl, state.compProg, "uHasStill", stillImgRef.current.ready && !!mon.wipeStillDataUrl ? 1 : 0);
      u1f(
        gl,
        state.compProg,
        "uMonitorOverlay",
        mon.overlayMode === "false-color" ? 1 : mon.overlayMode === "zebras" ? 2 : 0
      );

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    const tick = () => {
      raf = 0;
      drawFrame();
      const c = gradeRef.current?.cinema;
      const mon = monitorRef.current;
      const anim =
        !video.paused ||
        video.seeking ||
        mon.overlayMode === "zebras" ||
        ((c?.filmOptics?.grainAmount ?? 0) > 0.0002 && !video.paused);
      if (anim) {
        raf = requestAnimationFrame(tick);
      }
    };
    const wake = () => {
      if (!raf) raf = requestAnimationFrame(tick);
    };
    video.addEventListener("play", wake);
    video.addEventListener("seeked", wake);
    video.addEventListener("loadeddata", wake);
    video.addEventListener("timeupdate", wake);
    window.addEventListener("resize", wake);
    wake();
    return () => {
      video.removeEventListener("play", wake);
      video.removeEventListener("seeked", wake);
      video.removeEventListener("loadeddata", wake);
      video.removeEventListener("timeupdate", wake);
      window.removeEventListener("resize", wake);
      if (raf) cancelAnimationFrame(raf);
      video.style.opacity = previousOpacity;
    };
  }, [active, lut, renderKey, resolutionScale, videoRef]);

  return (
    <>
      <canvas
        ref={canvasRef}
        aria-hidden
        data-grade-canvas
        className="absolute pointer-events-none"
        style={{ objectFit: "contain", display: active && !failedRef.current ? "block" : "none" }}
      />
      {/* Interactive draggable split-screen wipe handle when Wipe Compare is enabled */}
      {active && monitor.wipeEnabled && videoRef.current && (
        <div
          className="absolute z-30 pointer-events-none"
          style={{
            left: `${videoRef.current.offsetLeft}px`,
            top: `${videoRef.current.offsetTop}px`,
            width: `${videoRef.current.clientWidth}px`,
            height: `${videoRef.current.clientHeight}px`,
          }}
        >
          <div className="absolute top-2 left-2 px-1.5 py-0.5 rounded bg-black/70 text-[10px] font-medium text-white/90">
            {monitor.wipeStillLabel ?? "Original"}
          </div>
          <div className="absolute top-2 right-2 px-1.5 py-0.5 rounded bg-blue-600/80 text-[10px] font-medium text-white">
            Graded
          </div>
          <div
            role="slider"
            aria-label="Split-screen wipe divider"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(monitor.wipeX * 100)}
            tabIndex={0}
            onPointerDown={(e) => {
              e.stopPropagation();
              e.currentTarget.setPointerCapture(e.pointerId);
            }}
            onPointerMove={(e) => {
              if (e.buttons !== 1) return;
              const parent = e.currentTarget.parentElement;
              if (!parent) return;
              const r = parent.getBoundingClientRect();
              const nx = Math.max(0.02, Math.min(0.98, (e.clientX - r.left) / Math.max(1, r.width)));
              updateColorMonitorState({ wipeX: nx });
            }}
            className="absolute top-0 bottom-0 w-5 -ml-2.5 cursor-ew-resize pointer-events-auto flex items-center justify-center"
            style={{ left: `${monitor.wipeX * 100}%` }}
          >
            <div className="w-6 h-6 rounded-full bg-white text-black shadow-lg ring-2 ring-black/40 flex items-center justify-center text-[10px] font-bold select-none">
              ⇄
            </div>
          </div>
        </div>
      )}
    </>
  );
};

export default GradeCanvas;
