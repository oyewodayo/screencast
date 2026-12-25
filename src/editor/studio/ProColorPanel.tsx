// src/editor/studio/ProColorPanel.tsx
//
// Stage 3 DaVinci Resolve–inspired Color Workspace panel:
//   - Color Space Transform (CST) Input/Output selectors (Rec.709, Display P3, S-Log3, C-Log, V-Log, Apple Log, PQ, HLG)
//   - Interactive 2D Primary Color Wheels (Lift, Gamma, Gain, Offset)
//   - Serial / Parallel / Layer / Outside Node Graph strip
//   - Capture Reference Still + Auto Shot Match (`engineShotMatch`)
//   - Live Video Scopes (`VideoScopesPanel`: RGB Parade / Waveform / Vectorscope)

import React, { useRef, useState } from "react";
import { IoAddOutline, IoColorWandOutline, IoRefreshOutline, IoCameraOutline } from "react-icons/io5";
import {
  DEFAULT_PRIMARY_GRADE,
  engineBakeColorGraphLut,
  engineShotMatch,
  type EngineColorNode,
  type EngineColorNodeGraph,
  type EngineColorNodeKind,
  type EngineColorSpace,
  type EngineFrameColorStats,
} from "../engineClient";
import { computeFrameColorStats, rgbToWheel, wheelToRgb } from "./proColorMath";
import { VideoScopesPanel } from "./VideoScopesPanel";

const COLOR_SPACES: Array<{ id: EngineColorSpace; label: string }> = [
  { id: "rec709", label: "Rec.709" },
  { id: "display-p3", label: "Display P3" },
  { id: "s-log3", label: "Sony S-Log3" },
  { id: "c-log", label: "Canon Log" },
  { id: "v-log", label: "Panasonic V-Log" },
  { id: "apple-log", label: "Apple Log" },
  { id: "rec2020-pq", label: "Rec.2020 PQ (HDR)" },
  { id: "rec2020-hlg", label: "Rec.2020 HLG (HDR)" },
  { id: "aces-cct", label: "ACEScct" },
];

interface WheelControlProps {
  label: string;
  rgb: [number, number, number];
  base: number;
  chromaScale: number;
  onChange: (next: [number, number, number]) => void;
}

const ColorWheel: React.FC<WheelControlProps> = ({ label, rgb, base, chromaScale, onChange }) => {
  const wheelRef = useRef<HTMLDivElement | null>(null);
  const { x, y, master } = rgbToWheel(rgb, base, chromaScale);

  const updateFromPointer = (clientX: number, clientY: number) => {
    const el = wheelRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const nx = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ny = -(((clientY - rect.top) / rect.height) * 2 - 1);
    onChange(wheelToRgb(nx, ny, master, base, chromaScale));
  };

  return (
    <div className="flex flex-col items-center gap-1">
      <div className="w-full flex items-center justify-between text-[10px] text-white/60">
        <span>{label}</span>
        <button
          type="button"
          onClick={() => onChange([base, base, base])}
          title={`Reset ${label}`}
          className="hover:text-white"
        >
          <IoRefreshOutline size={10} />
        </button>
      </div>
      <div
        ref={wheelRef}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          updateFromPointer(e.clientX, e.clientY);
        }}
        onPointerMove={(e) => {
          if (e.buttons !== 1) return;
          updateFromPointer(e.clientX, e.clientY);
        }}
        className="relative w-20 h-20 rounded-full ring-1 ring-white/20 cursor-crosshair select-none touch-none"
        style={{
          background:
            "radial-gradient(circle, rgba(25,25,28,0.92) 0%, rgba(25,25,28,0.45) 58%, transparent 100%), conic-gradient(from 90deg, #ff3b30, #ffcc00, #34c759, #32ade6, #007aff, #af52de, #ff3b30)",
        }}
      >
        <div
          className="absolute w-2.5 h-2.5 -ml-[5px] -mt-[5px] rounded-full bg-white shadow ring-1 ring-black pointer-events-none"
          style={{
            left: `${((x + 1) * 0.5) * 100}%`,
            top: `${((1 - y) * 0.5) * 100}%`,
          }}
        />
      </div>
      <input
        type="range"
        min={-0.5}
        max={0.5}
        step={0.01}
        value={master}
        onChange={(e) => onChange(wheelToRgb(x, y, parseFloat(e.target.value), base, chromaScale))}
        className="w-20 h-1 accent-blue-400"
        title={`${label} master luminance`}
      />
    </div>
  );
};

export interface ProColorPanelProps {
  onBakeCubeLut?: (cubeText: string) => void;
}

export const ProColorPanel: React.FC<ProColorPanelProps> = ({ onBakeCubeLut }) => {
  const [graph, setGraph] = useState<EngineColorNodeGraph>(() => ({
    inputSpace: "rec709",
    outputSpace: "rec709",
    tonemapHdrToSdr: true,
    nodes: [
      {
        id: "node_1",
        label: "01 Primary",
        kind: "serial",
        enabled: true,
        keyOutputGain: 1,
        primary: { ...DEFAULT_PRIMARY_GRADE },
      },
    ],
  }));
  const [activeNodeId, setActiveNodeId] = useState("node_1");
  const [stillStats, setStillStats] = useState<EngineFrameColorStats | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const activeNode = graph.nodes.find((n) => n.id === activeNodeId) ?? graph.nodes[0];

  const updateActiveNode = (patch: Partial<EngineColorNode>) => {
    setGraph((prev) => ({
      ...prev,
      nodes: prev.nodes.map((n) => (n.id === activeNode.id ? { ...n, ...patch } : n)),
    }));
  };

  const addNode = (kind: EngineColorNodeKind) => {
    const idx = graph.nodes.length + 1;
    const id = `node_${Date.now()}_${idx}`;
    const nextNode: EngineColorNode = {
      id,
      label: `${String(idx).padStart(2, "0")} ${kind[0].toUpperCase()}${kind.slice(1)}`,
      kind,
      enabled: true,
      keyOutputGain: 1,
      primary: { ...DEFAULT_PRIMARY_GRADE },
      ...(kind === "outside" ? { parentId: activeNode.id } : {}),
    };
    setGraph((prev) => ({ ...prev, nodes: [...prev.nodes, nextNode] }));
    setActiveNodeId(id);
  };

  const sampleCurrentVideoStats = (): EngineFrameColorStats | null => {
    const video = document.querySelector<HTMLVideoElement>(".video-container video");
    if (!video || video.readyState < 2) return null;
    const c = document.createElement("canvas");
    c.width = 64;
    c.height = 36;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, c.width, c.height);
    return computeFrameColorStats(ctx.getImageData(0, 0, c.width, c.height).data);
  };

  const handleBakeLut = async () => {
    try {
      const cube = await engineBakeColorGraphLut(graph, 33);
      onBakeCubeLut?.(cube);
      setStatus(`Baked 33³ CST + ${graph.nodes.length}-node LUT`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  };

  const handleShotMatch = async () => {
    const cur = sampleCurrentVideoStats();
    if (!cur || !stillStats) {
      setStatus("Grab a reference still first, then navigate to the shot to match.");
      return;
    }
    try {
      const matched = await engineShotMatch(cur, stillStats);
      updateActiveNode({ primary: matched });
      setStatus("Shot Match applied to active node");
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex flex-col gap-3 p-2.5 text-white/90 text-xs">
      {/* CST Input / Output */}
      <div className="grid grid-cols-2 gap-1.5">
        <label className="flex flex-col gap-0.5 text-[10px] text-white/50">
          Input CST
          <select
            value={graph.inputSpace}
            onChange={(e) =>
              setGraph((g) => ({ ...g, inputSpace: e.target.value as EngineColorSpace }))
            }
            className="bg-black/60 text-white/90 text-[11px] rounded px-1.5 py-1 ring-1 ring-white/10"
          >
            {COLOR_SPACES.map((cs) => (
              <option key={cs.id} value={cs.id}>
                {cs.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-0.5 text-[10px] text-white/50">
          Output CST
          <select
            value={graph.outputSpace}
            onChange={(e) =>
              setGraph((g) => ({ ...g, outputSpace: e.target.value as EngineColorSpace }))
            }
            className="bg-black/60 text-white/90 text-[11px] rounded px-1.5 py-1 ring-1 ring-white/10"
          >
            {COLOR_SPACES.map((cs) => (
              <option key={cs.id} value={cs.id}>
                {cs.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Node Graph Strip */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <span className="text-[10px] uppercase tracking-wider text-white/45 font-semibold">
            Color Nodes ({graph.nodes.length})
          </span>
          <div className="flex items-center gap-1">
            {(["serial", "parallel", "outside"] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => addNode(k)}
                className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/15 text-[10px] capitalize"
              >
                <IoAddOutline size={10} />
                {k}
              </button>
            ))}
          </div>
        </div>
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {graph.nodes.map((node) => (
            <button
              key={node.id}
              type="button"
              onClick={() => setActiveNodeId(node.id)}
              className={`shrink-0 px-2 py-1 rounded text-[10px] font-medium transition-colors ${
                node.id === activeNode.id
                  ? "bg-blue-500/25 text-blue-200 ring-1 ring-blue-400/50"
                  : "bg-white/5 text-white/60 hover:bg-white/10"
              }`}
            >
              {node.label}
            </button>
          ))}
        </div>
      </div>

      {/* 4 Primary Color Wheels */}
      <div className="grid grid-cols-2 gap-3 p-2 rounded-lg bg-black/40 ring-1 ring-white/10">
        <ColorWheel
          label="Lift"
          rgb={activeNode.primary.lift}
          base={0}
          chromaScale={0.35}
          onChange={(lift) => updateActiveNode({ primary: { ...activeNode.primary, lift } })}
        />
        <ColorWheel
          label="Gamma"
          rgb={activeNode.primary.gamma}
          base={0}
          chromaScale={0.5}
          onChange={(gamma) => updateActiveNode({ primary: { ...activeNode.primary, gamma } })}
        />
        <ColorWheel
          label="Gain"
          rgb={activeNode.primary.gain}
          base={1}
          chromaScale={0.5}
          onChange={(gain) => updateActiveNode({ primary: { ...activeNode.primary, gain } })}
        />
        <ColorWheel
          label="Offset"
          rgb={activeNode.primary.offset}
          base={0}
          chromaScale={0.35}
          onChange={(offset) => updateActiveNode({ primary: { ...activeNode.primary, offset } })}
        />
      </div>

      {/* Still Grab + Auto Shot Match + Bake LUT */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => {
            const s = sampleCurrentVideoStats();
            if (s) {
              setStillStats(s);
              setStatus("Reference still captured");
            }
          }}
          className="flex-1 flex items-center justify-center gap-1 py-1 rounded bg-white/10 hover:bg-white/15 text-[11px]"
        >
          <IoCameraOutline size={12} />
          Grab Still
        </button>
        <button
          type="button"
          disabled={!stillStats}
          onClick={() => void handleShotMatch()}
          className="flex-1 flex items-center justify-center gap-1 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 text-[11px] disabled:opacity-40"
        >
          <IoColorWandOutline size={12} />
          Shot Match
        </button>
        <button
          type="button"
          onClick={() => void handleBakeLut()}
          className="px-2.5 py-1 rounded bg-blue-500/25 hover:bg-blue-500/35 text-blue-200 text-[11px]"
        >
          Bake LUT
        </button>
      </div>

      {status && <p className="text-[10px] text-sky-300/90">{status}</p>}

      {/* Live Video Scopes */}
      <VideoScopesPanel />
    </div>
  );
};

export default ProColorPanel;
