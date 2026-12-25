// src/editor/studio/ProColorPanel.tsx
//
// Stage 3 DaVinci Resolve–inspired Color Workspace panel — wired LIVE to the active clip's
// `grade.proGraph`, which renders in real time via WebGL2 (`GradeCanvas.tsx`) and exports
// bit-identically via FFmpeg `lut3d` (`gradeLuts.ts` -> `videoExportPipeline.ts`).

import React, { useMemo, useRef, useState } from "react";
import {
  IoAddOutline,
  IoCameraOutline,
  IoCloseOutline,
  IoColorWandOutline,
  IoEyeOffOutline,
  IoEyeOutline,
  IoRefreshOutline,
} from "react-icons/io5";
import { GRADE_BYPASS_EVENT } from "../../components/docker/ColorGradeControls";
import { useEditor } from "../EditorContext";
import {
  DEFAULT_PRIMARY_GRADE,
  engineShotMatch,
  type EngineColorNode,
  type EngineColorNodeGraph,
  type EngineColorNodeKind,
  type EngineColorSpace,
  type EngineFrameColorStats,
  type EnginePrimaryGrade,
} from "../engineClient";
import {
  computeFrameColorStats,
  hasActiveProGraph,
  isColorNodeActive,
  rgbToWheel,
  wheelToRgb,
} from "./proColorMath";
import { VideoScopesPanel } from "./VideoScopesPanel";

const COLOR_SPACES: Array<{ id: EngineColorSpace; label: string }> = [
  { id: "rec709", label: "Rec.709 (Standard)" },
  { id: "display-p3", label: "Display P3" },
  { id: "s-log3", label: "Sony S-Log3" },
  { id: "c-log", label: "Canon Log" },
  { id: "v-log", label: "Panasonic V-Log" },
  { id: "apple-log", label: "Apple Log" },
  { id: "rec2020-pq", label: "Rec.2020 PQ (HDR)" },
  { id: "rec2020-hlg", label: "Rec.2020 HLG (HDR)" },
  { id: "aces-cct", label: "ACEScct" },
];

const NODE_KIND_HELP: Record<EngineColorNodeKind, string> = {
  serial: "Serial node: builds on top of the previous node (e.g. Node 1 = exposure/balance, Node 2 = creative look).",
  parallel: "Parallel node: blends evenly alongside neighboring parallel nodes instead of stacking sequentially.",
  layer: "Layer node: composites directly over the previous node.",
  outside: "Outside node: adjusts tones outside the previous node's mask/qualifier.",
};

function createDefaultGraph(): EngineColorNodeGraph {
  return {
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
  };
}

interface WheelControlProps {
  label: string;
  hint: string;
  rgb: [number, number, number];
  base: number;
  chromaScale: number;
  onChange: (next: [number, number, number]) => void;
}

const ColorWheel: React.FC<WheelControlProps> = ({
  label,
  hint,
  rgb,
  base,
  chromaScale,
  onChange,
}) => {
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
    <div className="flex flex-col items-center gap-1" title={hint}>
      <div className="w-full flex items-center justify-between text-[10px] text-white/70">
        <span className="font-medium">{label}</span>
        <button
          type="button"
          onClick={() => onChange([base, base, base])}
          title={`Reset ${label}`}
          className="text-white/45 hover:text-white"
        >
          <IoRefreshOutline size={11} />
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
        className="relative w-20 h-20 rounded-full ring-1 ring-white/25 cursor-crosshair select-none touch-none"
        style={{
          background:
            "radial-gradient(circle, rgba(25,25,28,0.88) 0%, rgba(25,25,28,0.4) 58%, transparent 100%), conic-gradient(from 90deg, #ff3b30, #ffcc00, #34c759, #32ade6, #007aff, #af52de, #ff3b30)",
        }}
      >
        <div
          className="absolute w-3 h-3 -ml-1.5 -mt-1.5 rounded-full bg-white shadow ring-1 ring-black pointer-events-none"
          style={{
            left: `${((x + 1) * 0.5) * 100}%`,
            top: `${((1 - y) * 0.5) * 100}%`,
          }}
        />
      </div>
      <input
        type="range"
        min={-0.6}
        max={0.6}
        step={0.01}
        value={master}
        onChange={(e) => onChange(wheelToRgb(x, y, parseFloat(e.target.value), base, chromaScale))}
        className="w-20 h-1 accent-blue-400 cursor-pointer"
        title={`${label} brightness (${master >= 0 ? "+" : ""}${master.toFixed(2)})`}
      />
    </div>
  );
};

export const ProColorPanel: React.FC = () => {
  const { editStore, activeClipEffects, primarySelectedClipId } = useEditor();

  // Target whichever clip is on screen (or selected, or the first clip).
  const targetClip = useMemo(() => {
    const byId = (id: string | null | undefined) =>
      id ? editStore.clips.find((c) => c.id === id) : undefined;
    return byId(activeClipEffects?.id) ?? byId(primarySelectedClipId) ?? editStore.clips[0] ?? null;
  }, [editStore.clips, activeClipEffects?.id, primarySelectedClipId]);

  const clipIndex = targetClip ? editStore.clips.findIndex((c) => c.id === targetClip.id) : -1;
  const graph: EngineColorNodeGraph = targetClip?.grade?.proGraph ?? createDefaultGraph();

  const [activeNodeId, setActiveNodeId] = useState<string>("node_1");
  const [stillStats, setStillStats] = useState<EngineFrameColorStats | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  const activeNode = graph.nodes.find((n) => n.id === activeNodeId) ?? graph.nodes[0];

  // Commits any Pro Color change directly onto the active clip -> live WebGL2 preview + exact export.
  const commitGraph = (nextGraph: EngineColorNodeGraph) => {
    if (!targetClip) return;
    const prevGrade = targetClip.grade ?? {};
    const keepGraph = hasActiveProGraph(nextGraph) || nextGraph.nodes.length > 1;
    const nextGrade = {
      ...prevGrade,
      proGraph: keepGraph ? nextGraph : undefined,
    };
    const hasAnyOther =
      Math.abs(nextGrade.exposure ?? 0) > 1e-4 ||
      Math.abs(nextGrade.contrast ?? 0) > 1e-4 ||
      Math.abs(nextGrade.saturation ?? 0) > 1e-4 ||
      Math.abs(nextGrade.temperature ?? 0) > 1e-4 ||
      Math.abs(nextGrade.tint ?? 0) > 1e-4 ||
      Math.abs(nextGrade.highlights ?? 0) > 1e-4 ||
      Math.abs(nextGrade.shadows ?? 0) > 1e-4 ||
      !!nextGrade.lut ||
      !!nextGrade.look ||
      !!nextGrade.proGraph;

    editStore.updateClipEffects(targetClip.id, {
      grade: hasAnyOther ? nextGrade : undefined,
    });
  };

  const updateActiveNode = (patch: Partial<EngineColorNode>) => {
    commitGraph({
      ...graph,
      nodes: graph.nodes.map((n) => (n.id === activeNode.id ? { ...n, ...patch } : n)),
    });
  };

  const updatePrimary = (patch: Partial<EnginePrimaryGrade>) => {
    updateActiveNode({ primary: { ...activeNode.primary, ...patch } });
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
    commitGraph({ ...graph, nodes: [...graph.nodes, nextNode] });
    setActiveNodeId(id);
  };

  const deleteNode = (id: string) => {
    if (graph.nodes.length <= 1) return;
    const remaining = graph.nodes.filter((n) => n.id !== id);
    commitGraph({ ...graph, nodes: remaining });
    if (activeNodeId === id) {
      setActiveNodeId(remaining[remaining.length - 1]?.id ?? "node_1");
    }
  };

  const toggleNodeEnabled = (id: string) => {
    commitGraph({
      ...graph,
      nodes: graph.nodes.map((n) => (n.id === id ? { ...n, enabled: !n.enabled } : n)),
    });
  };

  const resetAll = () => {
    const fresh = createDefaultGraph();
    commitGraph(fresh);
    setActiveNodeId("node_1");
    setStatus("Reset clip color grade");
  };

  const setBypass = (on: boolean) => {
    window.dispatchEvent(new CustomEvent(GRADE_BYPASS_EVENT, { detail: on }));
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

  const handleShotMatch = async () => {
    const cur = sampleCurrentVideoStats();
    if (!cur || !stillStats) {
      setStatus("Grab a reference still first, then move playhead to another clip and click Shot Match.");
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

  if (!targetClip) {
    return (
      <div className="p-4 text-xs text-white/50">
        Open or add a video clip on the timeline to grade its color.
      </div>
    );
  }

  const clipName = targetClip.sourcePath.split(/[\\/]/).pop() ?? "Clip";
  const hasAnyActiveGrade = hasActiveProGraph(graph);

  return (
    <div className="flex flex-col gap-3 p-2.5 text-white/90 text-xs">
      {/* Active Clip Header + Hold-to-Compare + Reset All */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="min-w-0">
          <div className="text-[10px] uppercase tracking-wider text-blue-300 font-semibold">
            Live Color Grade · Clip {clipIndex + 1}
          </div>
          <div className="text-[11px] text-white/60 truncate">{clipName}</div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {hasAnyActiveGrade && (
            <button
              type="button"
              onPointerDown={() => setBypass(true)}
              onPointerUp={() => setBypass(false)}
              onPointerLeave={() => setBypass(false)}
              title="Press and hold to view original ungraded video"
              className="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/15 text-[10px] text-white/80 select-none"
            >
              Compare
            </button>
          )}
          <button
            type="button"
            onClick={resetAll}
            title="Reset all color nodes and wheels on this clip"
            className="p-1 rounded bg-white/5 hover:bg-white/15 text-white/60 hover:text-white"
          >
            <IoRefreshOutline size={12} />
          </button>
        </div>
      </div>

      {/* CST Input / Output */}
      <div className="grid grid-cols-2 gap-1.5">
        <label className="flex flex-col gap-0.5 text-[10px] text-white/50">
          Input CST (Camera Log)
          <select
            value={graph.inputSpace}
            onChange={(e) =>
              commitGraph({ ...graph, inputSpace: e.target.value as EngineColorSpace })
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
          Output CST (Display)
          <select
            value={graph.outputSpace}
            onChange={(e) =>
              commitGraph({ ...graph, outputSpace: e.target.value as EngineColorSpace })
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

      {/* Color Node Pipeline (with enable/bypass + delete) */}
      <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-white/[0.03] ring-1 ring-white/10">
        <div className="flex items-center justify-between gap-1">
          <span className="text-[10px] uppercase tracking-wider text-white/50 font-semibold">
            Nodes ({graph.nodes.length})
          </span>
          <div className="flex items-center gap-1">
            {(["serial", "parallel", "outside"] as const).map((k) => (
              <button
                key={k}
                type="button"
                title={NODE_KIND_HELP[k]}
                onClick={() => addNode(k)}
                className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/15 text-[10px] capitalize"
              >
                <IoAddOutline size={10} />
                {k}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {graph.nodes.map((node) => {
            const isSelected = node.id === activeNode.id;
            const edited = isColorNodeActive(node);
            return (
              <div
                key={node.id}
                className={`flex items-center gap-1 pl-1.5 pr-1 py-0.5 rounded text-[10px] transition-colors ${
                  isSelected
                    ? "bg-blue-500/25 text-blue-100 ring-1 ring-blue-400/60"
                    : "bg-white/5 text-white/70 hover:bg-white/10"
                } ${!node.enabled ? "opacity-45 line-through" : ""}`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    edited ? "bg-emerald-400" : "bg-white/25"
                  }`}
                />
                <button
                  type="button"
                  onClick={() => setActiveNodeId(node.id)}
                  className="font-medium truncate max-w-[92px]"
                >
                  {node.label}
                </button>
                <button
                  type="button"
                  onClick={() => toggleNodeEnabled(node.id)}
                  title={node.enabled ? "Bypass this node" : "Enable this node"}
                  className="p-0.5 rounded hover:bg-white/15 text-white/60 hover:text-white"
                >
                  {node.enabled ? <IoEyeOutline size={10} /> : <IoEyeOffOutline size={10} />}
                </button>
                {graph.nodes.length > 1 && (
                  <button
                    type="button"
                    onClick={() => deleteNode(node.id)}
                    title={`Delete ${node.label}`}
                    className="p-0.5 rounded hover:bg-red-500/30 text-white/50 hover:text-red-200"
                  >
                    <IoCloseOutline size={11} />
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <p className="text-[10px] text-white/45 leading-snug">
          {NODE_KIND_HELP[activeNode.kind]}
        </p>
      </div>

      {/* 4 Interactive Primary Color Wheels */}
      <div className="grid grid-cols-2 gap-3 p-2 rounded-lg bg-black/45 ring-1 ring-white/10">
        <ColorWheel
          label="Lift"
          hint="Shadows tint & brightness — drag dot for color, slider below for brightness"
          rgb={activeNode.primary.lift}
          base={0}
          chromaScale={0.45}
          onChange={(lift) => updatePrimary({ lift })}
        />
        <ColorWheel
          label="Gamma"
          hint="Midtones tint & brightness — affects skin tones and overall mood"
          rgb={activeNode.primary.gamma}
          base={0}
          chromaScale={0.75}
          onChange={(gamma) => updatePrimary({ gamma })}
        />
        <ColorWheel
          label="Gain"
          hint="Highlights tint & brightness — affects sky and bright areas"
          rgb={activeNode.primary.gain}
          base={1}
          chromaScale={0.75}
          onChange={(gain) => updatePrimary({ gain })}
        />
        <ColorWheel
          label="Offset"
          hint="Global color tint & brightness across the entire image"
          rgb={activeNode.primary.offset}
          base={0}
          chromaScale={0.45}
          onChange={(offset) => updatePrimary({ offset })}
        />
      </div>

      {/* Precision Primary Sliders for the Active Node */}
      <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-black/35 ring-1 ring-white/10">
        {(
          [
            { key: "exposure", label: "Exposure", min: -2, max: 2, step: 0.05, fmt: (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(2)} EV` },
            { key: "contrast", label: "Contrast", min: 0.2, max: 2.0, step: 0.02, fmt: (v: number) => `${Math.round(v * 100)}%` },
            { key: "saturation", label: "Saturation", min: 0, max: 2.0, step: 0.02, fmt: (v: number) => `${Math.round(v * 100)}%` },
            { key: "temperature", label: "Temp", min: -1, max: 1, step: 0.02, fmt: (v: number) => `${Math.round(v * 100)}` },
            { key: "tint", label: "Tint", min: -1, max: 1, step: 0.02, fmt: (v: number) => `${Math.round(v * 100)}` },
          ] as const
        ).map((s) => {
          const val = activeNode.primary[s.key];
          return (
            <label key={s.key} className="flex items-center gap-2 text-[10px]">
              <span className="w-14 text-white/60 shrink-0">{s.label}</span>
              <input
                type="range"
                min={s.min}
                max={s.max}
                step={s.step}
                value={val}
                onChange={(e) => updatePrimary({ [s.key]: parseFloat(e.target.value) })}
                className="flex-1 h-1 accent-blue-400 cursor-pointer"
              />
              <span className="w-12 text-right font-mono text-white/75 tabular-nums">
                {s.fmt(val)}
              </span>
            </label>
          );
        })}
      </div>

      {/* Still Grab + Auto Shot Match */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => {
            const s = sampleCurrentVideoStats();
            if (s) {
              setStillStats(s);
              setStatus("Reference still captured — move to another clip and click Shot Match");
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
      </div>

      {status && <p className="text-[10px] text-sky-300/90 leading-snug">{status}</p>}

      {/* Live Video Scopes */}
      <VideoScopesPanel />
    </div>
  );
};

export default ProColorPanel;
