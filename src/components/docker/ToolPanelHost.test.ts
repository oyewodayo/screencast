import { describe, expect, it } from "vitest";
import {
  LEFT_DOCK_CURSOR_PX,
  LEFT_DOCK_EDGE_PX,
  RIGHT_SNAP_CURSOR_PX,
  RIGHT_SNAP_EDGE_PX,
  SNAP_EDGE_MARGIN,
  applyMagneticPull,
  clampFloatingPosition,
  computePopupSnapZone,
  isPrimaryDragPointer,
  popupHeaderHitHeight,
} from "./ToolPanelHost";

describe("ToolPanelHost magnetic drag & snap helpers", () => {
  it("activates left sidebar magnet near the far left when dockable", () => {
    expect(computePopupSnapZone(LEFT_DOCK_CURSOR_PX, 120, 270, 1440, true)).toBe("left");
    expect(computePopupSnapZone(150, LEFT_DOCK_EDGE_PX, 270, 1440, true)).toBe("left");
  });

  it("ignores left sidebar magnet when left docking is unavailable", () => {
    expect(computePopupSnapZone(10, 8, 270, 1440, false)).toBeNull();
  });

  it("activates right edge magnet when cursor or panel edge reaches the far right", () => {
    const viewport = 1440;
    const width = 270;
    expect(computePopupSnapZone(viewport - RIGHT_SNAP_CURSOR_PX, 900, width, viewport, true)).toBe("right");
    expect(computePopupSnapZone(1000, viewport - width - RIGHT_SNAP_EDGE_PX, width, viewport, true)).toBe("right");
  });

  it("returns null in the middle of the viewport", () => {
    expect(computePopupSnapZone(720, 580, 270, 1440, true)).toBeNull();
  });

  it("breaks narrow-viewport overlap by cursor side", () => {
    expect(computePopupSnapZone(40, 20, 270, 320, true)).toBe("left");
    expect(computePopupSnapZone(280, 20, 270, 320, true)).toBe("right");
  });

  it("clamps floating panel coordinates safely inside the viewport", () => {
    expect(clampFloatingPosition(-40, -10, 270, 320, 1280, 720, 8)).toEqual({ left: 8, top: 8 });
    expect(clampFloatingPosition(1200, 600, 270, 320, 1280, 720, 8)).toEqual({ left: 1002, top: 392 });
  });

  it("applies gentle magnetic pull toward the snapped edge", () => {
    const leftPull = applyMagneticPull(40, 270, 1440, "left");
    expect(leftPull).toBeGreaterThan(SNAP_EDGE_MARGIN);
    expect(leftPull).toBeLessThan(40);

    const targetRight = 1440 - 270 - SNAP_EDGE_MARGIN;
    const rightPull = applyMagneticPull(targetRight - 40, 270, 1440, "right");
    expect(rightPull).toBeGreaterThan(targetRight - 40);
    expect(rightPull).toBeLessThan(targetRight);

    expect(applyMagneticPull(500, 270, 1440, null)).toBe(500);
  });

  it("accepts touch, pen, and primary mouse pointers while ignoring secondary mouse buttons", () => {
    expect(isPrimaryDragPointer({ pointerType: "touch", button: 0 })).toBe(true);
    expect(isPrimaryDragPointer({ pointerType: "touch", button: -1 })).toBe(true);
    expect(isPrimaryDragPointer({ pointerType: "pen", button: 0 })).toBe(true);
    expect(isPrimaryDragPointer({ pointerType: "mouse", button: 0 })).toBe(true);
    expect(isPrimaryDragPointer({ pointerType: "mouse", button: 2 })).toBe(false);
    expect(isPrimaryDragPointer({ pointerType: "mouse", button: 1 })).toBe(false);
  });

  it("uses a larger ergonomic header hit height for touch and pen inputs", () => {
    expect(popupHeaderHitHeight("touch")).toBeGreaterThan(popupHeaderHitHeight("mouse"));
    expect(popupHeaderHitHeight("pen")).toBeGreaterThan(popupHeaderHitHeight("mouse"));
  });
});
