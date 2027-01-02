import { describe, expect, it } from "vitest";
import {
  markNeedsPlayablePreview,
  needsPlayablePreviewByCodec,
  needsPlayablePreviewByExt,
  shouldUsePlayablePreview,
} from "./playableVideo";

describe("playableVideo format & codec conform detection", () => {
  it("flags non-web containers case-insensitively (AVI, WMV, FLV, etc.)", () => {
    expect(needsPlayablePreviewByExt("C:\\Videos\\Brief_Recording_2.Avi")).toBe(true);
    expect(needsPlayablePreviewByExt("/tmp/clip.wmv")).toBe(true);
    expect(needsPlayablePreviewByExt("/tmp/clip.FLV")).toBe(true);
    expect(needsPlayablePreviewByExt("/tmp/clip.mp4")).toBe(false);
    expect(needsPlayablePreviewByExt("/tmp/clip.webm")).toBe(false);
    expect(needsPlayablePreviewByExt("C:\\Briefcast\\Projects\\Video Dec 25, 2026.briefvideo")).toBe(false);
    expect(needsPlayablePreviewByCodec("C:\\Briefcast\\Projects\\Video Dec 25, 2026.briefvideo", "unknown", "unknown")).toBe(false);
    expect(needsPlayablePreviewByCodec("C:\\Temp\\blank_1920x1080.png", "png", null)).toBe(false);
  });

  it("flags non-web video/audio codecs inside MP4/MOV and always fast-remuxes MKV while passing standard H.264/VP9", () => {
    expect(needsPlayablePreviewByCodec("clip.mp4", "h264", "aac")).toBe(false);
    expect(needsPlayablePreviewByCodec("clip.webm", "vp9", "opus")).toBe(false);
    expect(needsPlayablePreviewByCodec("clip.mov", "h264", "aac")).toBe(false);
    expect(needsPlayablePreviewByCodec("clip.mov", "h264", "ac3")).toBe(true);
    expect(needsPlayablePreviewByCodec("iphone.MOV", "hevc", "aac")).toBe(true);
    expect(needsPlayablePreviewByCodec("cam.mp4", "mpeg4", "mp3")).toBe(true);
    expect(needsPlayablePreviewByCodec("movie.mkv", "h264", "ac3")).toBe(true);
    expect(needsPlayablePreviewByCodec("movie.mkv", "h264", "aac")).toBe(true);
  });

  it("remembers flagged sources case- and slash-insensitively", () => {
    const winPath = "C:\\Users\\Demo\\Hevc_Clip.MOV";
    expect(shouldUsePlayablePreview(winPath)).toBe(false);
    markNeedsPlayablePreview(winPath);
    expect(shouldUsePlayablePreview("c:/users/demo/hevc_clip.mov")).toBe(true);
  });
});
