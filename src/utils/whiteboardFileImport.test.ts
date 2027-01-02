import { describe, expect, it } from "vitest";
import { getSchema } from "@tiptap/core";
import {
  extractLegacyPptSlides,
  isOpenablePresentation,
  isZipBytes,
} from "./whiteboardFileImport";
import { getDocContentExtensions } from "./docSchemaExtensions";
import { parseImageDimensionsFromBytes } from "./whiteboardImageCache";

function buildPptRecord(recVer: number, recType: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint16(0, recVer & 0x0f, true);
  view.setUint16(2, recType, true);
  view.setUint32(4, payload.length, true);
  out.set(payload, 8);
  return out;
}

function encodeUtf16Le(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < text.length; i++) {
    view.setUint16(i * 2, text.charCodeAt(i), true);
  }
  return out;
}

function encodeLatin1(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    out[i] = text.charCodeAt(i) & 0xff;
  }
  return out;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

describe("whiteboardFileImport", () => {
  it("detects .ppt and .pptx presentations case-insensitively", () => {
    expect(isOpenablePresentation("Quarterly Review.pptx")).toBe(true);
    expect(isOpenablePresentation("legacy-deck.ppt")).toBe(true);
    expect(isOpenablePresentation("SLIDES.PPTX")).toBe(true);
    expect(isOpenablePresentation("OLD.PPT")).toBe(true);
    expect(isOpenablePresentation("notes.docx")).toBe(false);
    expect(isOpenablePresentation("deck.pdf")).toBe(false);
    expect(isOpenablePresentation("recording.mp4")).toBe(false);
  });

  it("distinguishes ZIP (.pptx) from OLE2 (.ppt) magic bytes", () => {
    expect(isZipBytes(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]))).toBe(true);
    expect(isZipBytes(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1]))).toBe(false);
    expect(isZipBytes(new Uint8Array([0x50, 0x4b]))).toBe(false);
  });

  it("extracts slides from legacy binary .ppt TextCharsAtom and TextBytesAtom records", () => {
    const oleHeader = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    const persistAtom = () => buildPptRecord(0x00, 0x03f3, new Uint8Array(20));

    const fakePpt = concatBytes([
      oleHeader,
      persistAtom(),
      buildPptRecord(0x00, 0x0fa0, encodeUtf16Le("Q4 Engineering Roadmap")),
      buildPptRecord(0x00, 0x0fa8, encodeLatin1("Ship Whiteboard PPT support")),
      persistAtom(),
      buildPptRecord(0x00, 0x0fa0, encodeUtf16Le("Architecture Overview")),
      buildPptRecord(0x00, 0x0fa0, encodeUtf16Le("Clean grey code blocks\rZero regressions")),
    ]);

    const deck = extractLegacyPptSlides(fakePpt);
    expect(deck.slides).toHaveLength(2);
    expect(deck.slides[0].name).toBe("Q4 Engineering Roadmap");
    expect(deck.slides[0].nodes.some((n) => n.text.includes("Ship Whiteboard PPT support"))).toBe(true);
    expect(deck.slides[1].name).toBe("Architecture Overview");
    expect(deck.slides[1].nodes.some((n) => n.text.includes("Clean grey code blocks\nZero regressions"))).toBe(true);
  });
});

describe("DocCodeBlock schema", () => {
  it("defaults theme to light and serializes light/dark theme and language cleanly", () => {
    const schema = getSchema(getDocContentExtensions());
    const codeBlockType = schema.nodes.codeBlock;
    const defaultNode = codeBlockType.create({ language: "bash" }, schema.text("echo hi"));
    expect(defaultNode.attrs.theme).toBe("light");
    expect(defaultNode.attrs.language).toBe("bash");

    const lightDom = codeBlockType.spec.toDOM?.(defaultNode) as [string, Record<string, string>, unknown];
    expect(lightDom[0]).toBe("pre");
    expect(lightDom[1]["data-code-theme"]).toBe("light");

    const darkNode = codeBlockType.create(
      { language: "typescript", theme: "dark" },
      schema.text("const x: number = 1;")
    );
    expect(darkNode.attrs.theme).toBe("dark");
    const darkDom = codeBlockType.spec.toDOM?.(darkNode) as [string, Record<string, string>, unknown];
    expect(darkDom[1]["data-code-theme"]).toBe("dark");

    // Verify parseDOM reads data-code-theme back accurately and defaults missing/unknown to "light".
    const rule = codeBlockType.spec.parseDOM?.[0];
    expect(rule).toBeDefined();
    const fakeEl = (themeAttr: string | null) =>
      ({
        getAttribute: (name: string) => (name === "data-code-theme" ? themeAttr : null),
        firstElementChild: { getAttribute: () => "language-typescript" },
      }) as unknown as HTMLElement;
    const parsedDark = rule?.getAttrs?.(fakeEl("dark")) as Record<string, unknown>;
    const parsedLight = rule?.getAttrs?.(fakeEl(null)) as Record<string, unknown>;
    expect(parsedDark.theme).toBe("dark");
    expect(parsedLight.theme).toBe("light");
  });
});

describe("parseImageDimensionsFromBytes", () => {
  it("reads PNG, GIF, JPEG, and SVG dimensions directly from bytes", () => {
    // PNG IHDR (640x480)
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    const pngView = new DataView(png.buffer);
    pngView.setUint32(16, 640, false);
    pngView.setUint32(20, 480, false);
    expect(parseImageDimensionsFromBytes(png, "image/png")).toEqual({ width: 640, height: 480 });

    // GIF89a (320x200)
    const gif = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x40, 0x01, 0xc8, 0x00]);
    expect(parseImageDimensionsFromBytes(gif, "image/gif")).toEqual({ width: 320, height: 200 });

    // Minimal JPEG with SOF0 (1280x720)
    const jpg = new Uint8Array([
      0xff, 0xd8, // SOI
      0xff, 0xc0, // SOF0
      0x00, 0x0b, // length = 11
      0x08, // precision
      0x02, 0xd0, // height = 720
      0x05, 0x00, // width = 1280
      0x03, 0x01, 0x11, 0x00,
    ]);
    expect(parseImageDimensionsFromBytes(jpg, "image/jpeg")).toEqual({ width: 1280, height: 720 });

    // SVG with viewBox
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"></svg>');
    expect(parseImageDimensionsFromBytes(svg, "image/svg+xml")).toEqual({ width: 800, height: 450 });
  });
});
