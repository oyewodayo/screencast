// utils/latticeRegistry.ts
//
// Tiny zero-dependency side-channel registry shared between LatticeGaugeWidget.tsx (which pulls in
// Three.js and is React.lazy-loaded only when a board actually contains a latticeGauge node) and
// the pure export handlers (whiteboardHandlers.ts, latticeLoopExport.ts). Keeping this map in its
// own tiny file prevents Three.js from being pulled into the Whiteboard or Dashboard chunks.

export const latticeRenderOnDemand = new Map<string, () => void>();

export interface LatticeLoopRenderer {
  begin(width: number, height: number): void;
  frame(phase: number, timeSec: number): HTMLCanvasElement;
  end(): void;
}

export const latticeLoopRenderers = new Map<string, LatticeLoopRenderer>();
