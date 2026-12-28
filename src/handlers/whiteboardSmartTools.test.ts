import { describe, expect, it } from "vitest";
import {
  buildFlowchartQuickCreate,
  computeSmartGuides,
  hitTestEraserSegment,
  recognizeSmartInkShape,
  supportsFlowchartQuickCreate,
} from "./whiteboardSmartTools";
import { createDefaultWhiteboardNode, createFreehandWhiteboardNode } from "../utils/whiteboardTypes";

function sampleSegment(x0: number, y0: number, x1: number, y1: number, steps: number) {
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    pts.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t });
  }
  return pts;
}

function samplePolygon(corners: [number, number][], perEdge = 8) {
  const pts: { x: number; y: number }[] = [];
  for (let e = 0; e < corners.length; e++) {
    const [x0, y0] = corners[e];
    const [x1, y1] = corners[(e + 1) % corners.length];
    for (let i = 0; i < perEdge; i++) {
      const t = i / perEdge;
      pts.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t });
    }
  }
  pts.push({ x: corners[0][0], y: corners[0][1] });
  return pts;
}

describe("hitTestEraserSegment", () => {
  it("hits freehand strokes intersecting the swipe segment and skips misses", () => {
    const strokeA = createFreehandWhiteboardNode("s1", [
      { x: 100, y: 100 },
      { x: 200, y: 100 },
    ]);
    const strokeB = createFreehandWhiteboardNode("s2", [
      { x: 100, y: 300 },
      { x: 200, y: 300 },
    ]);
    const hits = hitTestEraserSegment([strokeA, strokeB], 150, 80, 150, 120, 10, false);
    expect(hits).toEqual(["s1"]);
  });

  it("protects diagram shapes by default unless eraseAllShapes is true, and never erases locked/artboard nodes", () => {
    const rect = { ...createDefaultWhiteboardNode("r1", "rectangle", 100, 100), x: 100, y: 100, width: 120, height: 60 };
    const locked = { ...createDefaultWhiteboardNode("r2", "rectangle", 100, 100), x: 100, y: 100, width: 120, height: 60, locked: true };
    const frame = { ...createDefaultWhiteboardNode("f1", "artboard", 100, 100), x: 50, y: 50, width: 400, height: 300 };

    expect(hitTestEraserSegment([frame, rect, locked], 120, 120, 160, 120, 12, false)).toEqual([]);
    expect(hitTestEraserSegment([frame, rect, locked], 120, 120, 160, 120, 12, true)).toEqual(["r1"]);
  });
});

describe("computeSmartGuides", () => {
  it("snaps aligned edges/centers and returns alignment lines", () => {
    const refNode = { ...createDefaultWhiteboardNode("ref", "rectangle", 0, 0), x: 100, y: 100, width: 120, height: 60 };
    const dragged = { x: 103, y: 240, width: 120, height: 60 };
    const res = computeSmartGuides(dragged, [refNode], new Set(["dragged"]), 6);
    expect(res.dx).toBeCloseTo(-3, 5);
    expect(res.lines.some((l) => l.axis === "x" && l.coord === 100)).toBe(true);
  });

  it("detects equal horizontal spacing between neighboring shapes", () => {
    const left = { ...createDefaultWhiteboardNode("l", "rectangle", 0, 0), x: 0, y: 100, width: 100, height: 60 };
    const right = { ...createDefaultWhiteboardNode("r", "rectangle", 0, 0), x: 300, y: 100, width: 100, height: 60 };
    // Exact center between 100..300 for a 100px wide box is x=150 (gaps 50px & 50px); test near-center x=152
    const res = computeSmartGuides({ x: 152, y: 100, width: 100, height: 60 }, [left, right], new Set(["mid"]), 6);
    expect(res.dx).toBeCloseTo(-2, 5);
    expect(res.spacings.length).toBe(2);
    expect(res.spacings[0].gap).toBe(50);
    expect(res.spacings[1].gap).toBe(50);
  });

  it("detects equal vertical spacing when extending a column", () => {
    const top1 = { ...createDefaultWhiteboardNode("t1", "rectangle", 0, 0), x: 100, y: 0, width: 120, height: 60 };
    const top2 = { ...createDefaultWhiteboardNode("t2", "rectangle", 0, 0), x: 100, y: 100, width: 120, height: 60 }; // gap = 40
    // Place 3rd box near y=202 (gap 42 vs 40)
    const res = computeSmartGuides({ x: 100, y: 202, width: 120, height: 60 }, [top1, top2], new Set(["t3"]), 6);
    expect(res.dy).toBeCloseTo(-2, 5);
    expect(res.spacings.length).toBe(2);
    expect(res.spacings[0].gap).toBe(40);
  });
});

describe("recognizeSmartInkShape", () => {
  it("recognizes straight lines", () => {
    const pts = sampleSegment(10, 20, 220, 140, 20);
    const res = recognizeSmartInkShape(pts);
    expect(res?.shapeType).toBe("line");
    expect(res?.start).toEqual({ x: 10, y: 20 });
    expect(res?.end).toEqual({ x: 220, y: 140 });
  });

  it("recognizes hand-drawn circles as square-aspect ellipses", () => {
    const pts: { x: number; y: number }[] = [];
    for (let i = 0; i <= 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      pts.push({ x: 200 + Math.cos(a) * 60, y: 200 + Math.sin(a) * 58 });
    }
    const res = recognizeSmartInkShape(pts);
    expect(res?.shapeType).toBe("ellipse");
    expect(Math.abs((res?.width ?? 0) - (res?.height ?? 0))).toBeLessThan(1);
  });

  it("recognizes rectangles, diamonds, and triangles", () => {
    const rectPts = samplePolygon(
      [
        [50, 50],
        [230, 50],
        [230, 150],
        [50, 150],
      ],
      10
    );
    expect(recognizeSmartInkShape(rectPts)?.shapeType).toBe("rectangle");

    const diamondPts = samplePolygon(
      [
        [150, 40],
        [240, 120],
        [150, 200],
        [60, 120],
      ],
      10
    );
    expect(recognizeSmartInkShape(diamondPts)?.shapeType).toBe("diamond");

    const triPts = samplePolygon(
      [
        [150, 40],
        [250, 190],
        [50, 190],
      ],
      10
    );
    expect(recognizeSmartInkShape(triPts)?.shapeType).toBe("triangle");
  });

  it("returns null for short strokes or wavy handwriting", () => {
    expect(recognizeSmartInkShape([{ x: 0, y: 0 }, { x: 10, y: 10 }])).toBeNull();
    const wavy: { x: number; y: number }[] = [];
    for (let i = 0; i < 40; i++) {
      wavy.push({ x: i * 6, y: 100 + Math.sin(i * 0.9) * 28 });
    }
    expect(recognizeSmartInkShape(wavy)).toBeNull();
  });
});

describe("flowchart quick-create spawner", () => {
  it("filters eligible diagram shapes properly", () => {
    const rect = createDefaultWhiteboardNode("r", "rectangle", 0, 0);
    const frame = createDefaultWhiteboardNode("f", "artboard", 0, 0);
    const topic = createDefaultWhiteboardNode("m", "mindmapTopic", 0, 0);
    const locked = { ...rect, locked: true };

    expect(supportsFlowchartQuickCreate(rect)).toBe(true);
    expect(supportsFlowchartQuickCreate(frame)).toBe(false);
    expect(supportsFlowchartQuickCreate(topic)).toBe(false);
    expect(supportsFlowchartQuickCreate(locked)).toBe(false);
  });

  it("spawns connected sibling preserving style, converts diamond to rectangle, and avoids overlaps", () => {
    const source = {
      ...createDefaultWhiteboardNode("src", "diamond", 0, 0),
      x: 100,
      y: 100,
      width: 140,
      height: 80,
      fillColor: "#eff6ff",
      strokeColor: "#2563eb",
    };
    const blocker = {
      ...createDefaultWhiteboardNode("blk", "rectangle", 0, 0),
      x: 328,
      y: 100,
      width: 140,
      height: 80,
    };

    const { node, edge } = buildFlowchartQuickCreate(source, "right", [source, blocker]);
    expect(node.shapeType).toBe("rectangle");
    expect(node.fillColor).toBe("#eff6ff");
    expect(node.strokeColor).toBe("#2563eb");
    // Nudged below blocker to avoid overlap
    expect(node.y).toBeGreaterThan(blocker.y + blocker.height - 8);
    expect(edge.source).toEqual({ nodeId: "src", anchor: "right" });
    expect(edge.target).toEqual({ nodeId: node.id, anchor: "left" });
    expect(edge.routing).toBe("orthogonal");
    expect(edge.endArrowType).toBe("triangle");
  });
});
