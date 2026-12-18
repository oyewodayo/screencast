// handlers/whiteboardPptxExport.test.ts
import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { exportWhiteboardToPptx, latexToOmmlInner } from "./whiteboardPptxExport";
import { importPptxSlides } from "./whiteboardSlidesImport";
import {
  createDefaultWhiteboardEdge,
  createDefaultWhiteboardNode,
  createEmptyWhiteboardPage,
  WhiteboardNode,
} from "../utils/whiteboardTypes";

describe("whiteboardPptxExport", () => {
  it("converts LaTeX formulas into valid Office Math (OMML) elements", () => {
    const subSup = latexToOmmlInner("P_L(p) = 3p^2 - 2p^3");
    expect(subSup).toContain("<m:sSub>");
    expect(subSup).toContain("<m:sSup>");

    const fracRoot = latexToOmmlInner("\\frac{1}{\\sqrt{2}}");
    expect(fracRoot).toContain("<m:f>");
    expect(fracRoot).toContain("<m:rad>");

    const sumOp = latexToOmmlInner("\\sum_{k} K_k^\\dagger K_k = I");
    expect(sumOp).toContain("<m:nary>");
    expect(sumOp).toContain("∑");
    expect(sumOp).toContain("†");

    const ket = latexToOmmlInner("\\left|\\psi_L\\right\\rangle");
    expect(ket).toContain("<m:d>");
    expect(ket).toContain("ψ");
    expect(ket).toContain("⟩");
  });

  it("exports a multi-slide Whiteboard deck with shapes, gradients, inline OMML math, display equations, tables, images, connectors, and speaker notes — and round-trips cleanly", async () => {
    const page = createEmptyWhiteboardPage("p1", "Deck");
    const frame1: WhiteboardNode = {
      ...createDefaultWhiteboardNode("f1", "artboard", 0, 0),
      x: 0,
      y: 0,
      width: 960,
      height: 540,
      fillColor: "#ffffff",
      text: "Slide 1",
    };
    const titleNode: WhiteboardNode = {
      ...createDefaultWhiteboardNode("n-title", "text", 0, 0),
      x: 48,
      y: 36,
      width: 860,
      height: 48,
      text: "Logical Error Probability",
      fontSize: 28,
      fontWeight: "bold",
      fontColor: "#0f172a",
    };
    const richCard: WhiteboardNode = {
      ...createDefaultWhiteboardNode("n-card", "rectangle", 0, 0),
      x: 48,
      y: 110,
      width: 420,
      height: 180,
      cornerRadius: 12,
      fillType: "linear",
      fillColor: "#f8fafc",
      fillGradientStops: [
        { offset: 0, color: "#f8fafc" },
        { offset: 1, color: "#e2e8f0" },
      ],
      fillGradientAngle: 90,
      strokeColor: "#cbd5e1",
      strokeWidth: 1,
      text: "Break-Even: P_L(p) < p",
      paragraphSpacing: 6,
      textRuns: [
        { text: "Break-Even: ", bold: true },
        { text: "P_L(p) < p", mathLatex: "P_L(p) < p" },
      ],
      fontSize: 14,
      fontColor: "#111827",
    };
    const eqNode: WhiteboardNode = {
      ...createDefaultWhiteboardNode("n-eq", "equation", 0, 0),
      x: 48,
      y: 320,
      width: 420,
      height: 70,
      text: "P_L(p) = 3p^2 - 2p^3",
      fontSize: 22,
      fontColor: "#111827",
    };
    const tableNode: WhiteboardNode = {
      ...createDefaultWhiteboardNode("n-tbl", "table", 0, 0),
      x: 500,
      y: 110,
      width: 400,
      height: 180,
      tableRows: 2,
      tableCols: 2,
      tableHeaderRow: true,
      tableOuterBorder: false,
      strokeColor: "#ffffff",
      strokeWidth: 1,
      tableCellText: [
        ["Exact P_L", "Gain"],
        ["0.000298", "33.6×"],
      ],
      tableCellFill: [
        ["#eef2f6", "#eef2f6"],
        ["#ffffff", "#ffffff"],
      ],
      tableCellRuns: [
        [[{ text: "Exact ", bold: true }, { text: "P_L", mathLatex: "P_L" }], null],
        [null, null],
      ],
      fontSize: 13,
      fontColor: "#111827",
    };
    const imgNode: WhiteboardNode = {
      ...createDefaultWhiteboardNode("n-img", "image", 0, 0),
      x: 500,
      y: 320,
      width: 180,
      height: 120,
      assetFileName: "diagram.png",
      naturalWidth: 180,
      naturalHeight: 120,
    };
    const notesNode: WhiteboardNode = {
      ...createDefaultWhiteboardNode("n-notes", "note", 0, 0),
      x: 0,
      y: 558,
      width: 420,
      height: 110,
      text: "Speaker notes:\nExplain the 3-qubit majority vote clearly.",
    };
    const edge = {
      ...createDefaultWhiteboardEdge("e1", { x: 468, y: 200 }, { x: 500, y: 200 }),
      strokeColor: "#2563eb",
      strokeWidth: 2,
      endArrowType: "triangle" as const,
    };

    page.nodes = [frame1, titleNode, richCard, eqNode, tableNode, imgNode, notesNode];
    page.edges = [edge];

    const pptxBytes = await exportWhiteboardToPptx([page], page, [frame1], {
      title: "QEC Deck",
      loadImageBytes: async () => ({
        bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
        ext: "png",
      }),
    });

    // Verify valid OOXML ZIP layout
    const zip = await JSZip.loadAsync(pptxBytes);
    expect(zip.file("[Content_Types].xml")).toBeTruthy();
    expect(zip.file("ppt/presentation.xml")).toBeTruthy();
    expect(zip.file("ppt/slides/slide1.xml")).toBeTruthy();
    expect(zip.file("ppt/notesSlides/notesSlide1.xml")).toBeTruthy();
    expect(zip.file("ppt/media/image1.png")).toBeTruthy();

    const slideXml = await zip.file("ppt/slides/slide1.xml")!.async("string");
    expect(slideXml).toContain("<m:oMath");
    expect(slideXml).toContain("<m:oMathPara");
    expect(slideXml).toContain("<a:gradFill>");
    expect(slideXml).toContain("<a:tbl>");

    // Round-trip back through our own PPTX importer
    const reimported = await importPptxSlides(pptxBytes, {
      includeSpeakerNotes: true,
      saveImage: async () => ({ assetFileName: "rt.png", naturalWidth: 180, naturalHeight: 120 }),
    });
    expect(reimported.slides.length).toBe(1);
    const rtNodes = reimported.slides[0].nodes;
    expect(rtNodes.some((n) => n.shapeType === "text" && n.text.includes("Logical Error Probability"))).toBe(true);
    expect(rtNodes.some((n) => n.fillType === "linear" && n.textRuns?.some((r) => Boolean(r.mathLatex)))).toBe(true);
    expect(rtNodes.some((n) => n.shapeType === "equation" && n.text.includes("{P}_{L}"))).toBe(true);
    const rtTable = rtNodes.find((n) => n.shapeType === "table");
    expect(rtTable?.tableCellRuns?.[0]?.[0]?.some((r) => Boolean(r.mathLatex))).toBe(true);
    expect(rtNodes.some((n) => n.shapeType === "image")).toBe(true);
    expect(rtNodes.some((n) => n.shapeType === "note" && n.text.includes("majority vote"))).toBe(true);
    expect(reimported.slides[0].edges.length).toBe(1);
  });
});
