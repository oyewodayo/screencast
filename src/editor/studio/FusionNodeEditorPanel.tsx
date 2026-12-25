// src/editor/studio/FusionNodeEditorPanel.tsx
//
// Stage 4 DaVinci Fusion–style VFX Node Compositor & Briefcast Vision Workspace Panel:
//   - Interactive Node DAG Canvas (MediaIn -> DeltaKeyer / RotoBezier / PlanarPin / MagicMask / Glow -> MediaOut)
//   - Live Rust DAG compilation & cycle check (`engineVfxCompileGraph`)
//   - Embedded Three.js 3D Workspace Preview (`Scene3DPreviewCanvas`)
//   - Briefcast Vision Semantic Footage Search (`engineVisionIndexFootage` / `engineVisionSearchFootage`)

import React, { useMemo, useState } from "react";
import { IoAddOutline, IoCheckmarkCircleOutline, IoCubeOutline, IoSearchOutline } from "react-icons/io5";
import { useEditor } from "../EditorContext";
import {
  engineVfxCompileGraph,
  engineVisionIndexFootage,
  engineVisionSearchFootage,
  secondsToTicks,
  ticksToSeconds,
  type EngineFootageSearchHit,
  type EngineVfxNode,
  type EngineVfxNodeGraph,
} from "../engineClient";
import { Scene3DPreviewCanvas } from "./Scene3DPreviewCanvas";

const DEFAULT_GRAPH: EngineVfxNodeGraph = {
  id: "vfx_main",
  name: "Main Fusion Comp",
  nodes: [
    { id: "in_1", label: "MediaIn1", x: 14, y: 42, enabled: true, op: { op: "mediaIn", sourcePath: "" } },
    {
      id: "fx_1",
      label: "Glow",
      x: 102,
      y: 42,
      enabled: true,
      op: { op: "glow", threshold: 0.75, radiusPx: 12, intensity: 0.6 },
    },
    { id: "out_1", label: "MediaOut", x: 188, y: 42, enabled: true, op: { op: "mediaOut" } },
  ],
  edges: [
    { fromNode: "in_1", toNode: "fx_1", toPort: "input" },
    { fromNode: "fx_1", toNode: "out_1", toPort: "input" },
  ],
};

type AddableOpKind = "blur" | "glow" | "deltaKeyer" | "rotoBezier" | "planarPin" | "magicMask" | "scene3D";

export const FusionNodeEditorPanel: React.FC = () => {
  const { editStore, commandBus } = useEditor();
  const [graph, setGraph] = useState<EngineVfxNodeGraph>(DEFAULT_GRAPH);
  const [selectedNodeId, setSelectedNodeId] = useState<string>("fx_1");
  const [compileMsg, setCompileMsg] = useState<string | null>(null);
  const [show3D, setShow3D] = useState(true);
  const [title3D, setTitle3D] = useState("BRIEFCAST 3D");
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<EngineFootageSearchHit[]>([]);

  const selectedNode = useMemo(
    () => graph.nodes.find((n) => n.id === selectedNodeId) ?? graph.nodes[0],
    [graph.nodes, selectedNodeId]
  );

  const insertNodeBeforeOut = (kind: AddableOpKind) => {
    const outNode = graph.nodes.find((n) => n.op.op === "mediaOut");
    if (!outNode) return;
    const prevEdge = graph.edges.find((e) => e.toNode === outNode.id);
    const id = `n_${Date.now()}`;
    const opMap: Record<AddableOpKind, Record<string, unknown>> = {
      blur: { op: "blur", radiusPx: 8 },
      glow: { op: "glow", threshold: 0.7, radiusPx: 14, intensity: 0.7 },
      deltaKeyer: { op: "deltaKeyer", keyRgb: [0, 0.8, 0.1], tolerance: 0.25, softness: 0.1, spillSuppress: 0.8, erodePx: 1 },
      rotoBezier: { op: "rotoBezier", spline: { closed: true, featherPx: 4, invert: false, shutterAngleDeg: 180, keyframes: [] } },
      planarPin: { op: "planarPin", corners: [[0.1, 0.1], [0.9, 0.1], [0.9, 0.9], [0.1, 0.9]] },
      magicMask: { op: "magicMask", promptId: "mask_1", featherPx: 2, invert: false },
      scene3D: { op: "scene3D", cameraFovDeg: 45, cameraPos: [0, 0, 4], text3d: title3D, particlesEnabled: true },
    };
    const labelMap: Record<AddableOpKind, string> = {
      blur: "Blur",
      glow: "Glow",
      deltaKeyer: "DeltaKeyer",
      rotoBezier: "BezierRoto",
      planarPin: "PlanarPin",
      magicMask: "MagicMask",
      scene3D: "Scene3D",
    };

    const newNode: EngineVfxNode = {
      id,
      label: labelMap[kind],
      x: Math.max(20, outNode.x - 10),
      y: 42 + ((graph.nodes.length % 2) * 28 - 14),
      enabled: true,
      op: opMap[kind],
    };

    const nextNodes = graph.nodes.map((n) =>
      n.id === outNode.id ? { ...n, x: n.x + 82 } : n
    );
    nextNodes.splice(nextNodes.length - 1, 0, newNode);

    const nextEdges = graph.edges.filter((e) => e !== prevEdge);
    if (prevEdge) {
      nextEdges.push({ fromNode: prevEdge.fromNode, toNode: id, toPort: "input" });
    }
    nextEdges.push({ fromNode: id, toNode: outNode.id, toPort: "input" });

    setGraph({ ...graph, nodes: nextNodes, edges: nextEdges });
    setSelectedNodeId(id);
  };

  const handleValidateDag = async () => {
    try {
      const plan = await engineVfxCompileGraph(graph);
      setCompileMsg(`Valid DAG · ${plan.activeNodeCount} active nodes · order: ${plan.executionOrder.join(" → ")}`);
    } catch (err) {
      setCompileMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleVisionSearch = async () => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits([]);
      return;
    }
    // Index current transcript/chapters/markers on-demand into Rust FootageSemanticIndex.
    const moments = editStore.chapters.map((ch) => ({
      id: ch.id,
      sourcePath: ch.sourcePath,
      startTicks: secondsToTicks(ch.sourceTime),
      endTicks: secondsToTicks(ch.sourceTime + 5),
      transcript: ch.label,
      tags: ["chapter"],
    }));
    for (const m of editStore.markers) {
      moments.push({
        id: m.id,
        sourcePath: editStore.clips[0]?.sourcePath ?? "",
        startTicks: secondsToTicks(m.time),
        endTicks: secondsToTicks(m.time + 2),
        transcript: m.label,
        tags: ["marker", m.color],
      });
    }
    try {
      await engineVisionIndexFootage(moments);
      const hits = await engineVisionSearchFootage(q, 8);
      setSearchHits(hits);
    } catch {
      setSearchHits([]);
    }
  };

  return (
    <div className="flex flex-col gap-3 p-2.5 text-white/90 text-xs">
      {/* Fusion Node Graph Header */}
      <div className="flex items-center justify-between">
        <span className="text-[10px] uppercase tracking-wider text-white/45 font-semibold">
          Fusion VFX Node Graph
        </span>
        <button
          type="button"
          onClick={() => void handleValidateDag()}
          className="flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 text-[10px]"
        >
          <IoCheckmarkCircleOutline size={11} />
          Compile DAG
        </button>
      </div>

      {/* Add VFX Node Palette */}
      <div className="flex flex-wrap gap-1">
        {(["deltaKeyer", "rotoBezier", "planarPin", "magicMask", "blur", "glow", "scene3D"] as const).map(
          (k) => (
            <button
              key={k}
              type="button"
              onClick={() => insertNodeBeforeOut(k)}
              className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/15 text-[10px] text-white/80"
            >
              <IoAddOutline size={10} />
              {k}
            </button>
          )
        )}
      </div>

      {/* Interactive Node Flow Viewport */}
      <div className="relative h-32 rounded-lg bg-[#0b0d12] ring-1 ring-white/10 overflow-x-auto overflow-y-hidden select-none">
        <svg className="absolute inset-0 w-full h-full pointer-events-none" style={{ minWidth: 420 }}>
          {graph.edges.map((edge, idx) => {
            const from = graph.nodes.find((n) => n.id === edge.fromNode);
            const to = graph.nodes.find((n) => n.id === edge.toNode);
            if (!from || !to) return null;
            const x1 = from.x + 68;
            const y1 = from.y + 14;
            const x2 = to.x;
            const y2 = to.y + 14;
            const cx = (x1 + x2) / 2;
            return (
              <path
                key={idx}
                d={`M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`}
                fill="none"
                stroke="#38bdf8"
                strokeWidth="1.5"
                strokeOpacity="0.65"
              />
            );
          })}
        </svg>

        {graph.nodes.map((node) => {
          const active = node.id === selectedNode?.id;
          return (
            <button
              key={node.id}
              type="button"
              onClick={() => setSelectedNodeId(node.id)}
              style={{ left: node.x, top: node.y }}
              className={`absolute w-[68px] h-7 rounded px-1.5 text-[10px] font-medium truncate transition-colors ${
                active
                  ? "bg-blue-500/30 text-blue-100 ring-1 ring-blue-400"
                  : "bg-neutral-800/95 text-white/75 ring-1 ring-white/15 hover:bg-neutral-700"
              }`}
            >
              {node.label}
            </button>
          );
        })}
      </div>

      {compileMsg && <p className="text-[10px] font-mono text-emerald-300/90 leading-snug">{compileMsg}</p>}

      {/* 3D Workspace Section (Three.js) */}
      <div className="flex flex-col gap-1.5 pt-2 border-t border-white/10">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-white/45 font-semibold">
            <IoCubeOutline size={12} />
            3D Scene Space
          </span>
          <button
            type="button"
            onClick={() => setShow3D((v) => !v)}
            className="text-[10px] text-blue-300 hover:underline"
          >
            {show3D ? "Hide" : "Show"}
          </button>
        </div>
        {show3D && (
          <>
            <input
              type="text"
              value={title3D}
              onChange={(e) => setTitle3D(e.target.value)}
              placeholder="3D Title text..."
              className="bg-black/60 text-white/90 text-[11px] rounded px-2 py-1 ring-1 ring-white/10 outline-none"
            />
            <Scene3DPreviewCanvas titleText={title3D} />
          </>
        )}
      </div>

      {/* Briefcast Vision — Semantic Footage Search */}
      <div className="flex flex-col gap-1.5 pt-2 border-t border-white/10">
        <span className="text-[10px] uppercase tracking-wider text-white/45 font-semibold">
          Briefcast Vision · Semantic Footage Search
        </span>
        <div className="flex items-center gap-1">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleVisionSearch();
            }}
            placeholder="Search scenes, markers, OCR, speech…"
            className="flex-1 min-w-0 bg-black/60 text-white/90 text-[11px] rounded px-2 py-1 ring-1 ring-white/10 outline-none"
          />
          <button
            type="button"
            onClick={() => void handleVisionSearch()}
            className="p-1.5 rounded bg-blue-500/25 hover:bg-blue-500/35 text-blue-200"
            title="Search footage"
          >
            <IoSearchOutline size={12} />
          </button>
        </div>
        {searchHits.length > 0 && (
          <div className="flex flex-col gap-1 max-h-28 overflow-y-auto">
            {searchHits.map((hit) => {
              const sec = ticksToSeconds(hit.moment.startTicks);
              return (
                <button
                  key={hit.moment.id}
                  type="button"
                  onClick={() =>
                    void commandBus.dispatch({ type: "transport.seek", outputTime: sec }, "ui")
                  }
                  className="flex items-center justify-between gap-2 px-2 py-1 rounded bg-white/5 hover:bg-white/10 text-left text-[10px]"
                >
                  <span className="truncate text-white/85">{hit.moment.transcript}</span>
                  <span className="font-mono text-amber-300 shrink-0">{sec.toFixed(1)}s</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default FusionNodeEditorPanel;
