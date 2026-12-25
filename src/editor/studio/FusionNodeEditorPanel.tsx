// src/editor/studio/FusionNodeEditorPanel.tsx
//
// Stage 4 DaVinci Fusion–style VFX Node Compositor & Briefcast Vision Workspace Panel:
//   - Live VFX Node DAG wired directly to the active clip's preview & FFmpeg export via
//     managed Fusion Adjustment Layers (Glow, Blur, Vignette/Matte) + live Clip FX
//     (RGB Split / Echo / Focus) + real tool launchers (Find & Hide Mask, Motion Track).
//   - Full node management: add, bypass (eye), delete, parameter sliders, and DAG validation.
//   - Embedded Three.js 3D Workspace (`Scene3DPreviewCanvas`) with 1-click transparent PNG
//     "Add 3D Title to Timeline".
//   - Briefcast Vision Semantic Footage Search across captions, text overlays, chapters,
//     markers, clips, and tracked blurs.

import React, { useMemo, useRef, useState } from "react";
import {
  IoAddOutline,
  IoCheckmarkCircleOutline,
  IoCloseOutline,
  IoCubeOutline,
  IoEyeOffOutline,
  IoEyeOutline,
  IoLayersOutline,
  IoRefreshOutline,
  IoSearchOutline,
} from "react-icons/io5";
import {
  cancelBackgroundRemoval,
  removeBackground,
  useBackgroundJob,
} from "../../utils/backgroundRemoval";
import { buildCaptionLines } from "../../utils/captions";
import { clipOutputDuration } from "../../utils/clipTiming";
import { getPlayheadOutputTime } from "../../utils/playheadStore";
import type { ClipFxKind } from "../../utils/videoEditTypes";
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

const FUSION_LAYER_PREFIX = "Fusion VFX · ";

function createInitialGraph(): EngineVfxNodeGraph {
  return {
    id: "vfx_main",
    name: "Main Fusion Comp",
    nodes: [
      { id: "in_1", label: "MediaIn1", x: 14, y: 42, enabled: true, op: { op: "mediaIn", sourcePath: "" } },
      { id: "out_1", label: "MediaOut", x: 140, y: 42, enabled: true, op: { op: "mediaOut" } },
    ],
    edges: [{ fromNode: "in_1", toNode: "out_1", toPort: "input" }],
  };
}

type AddableOpKind = "glow" | "blur" | "rgbsplit" | "echo" | "vignette" | "magicMask" | "textBehind" | "blurMask" | "scene3D";

const NODE_META: Record<AddableOpKind, { label: string; tip: string }> = {
  glow: { label: "Glow", tip: "Warm highlight bloom & lift — live in preview and export" },
  blur: { label: "Blur", tip: "Gaussian blur pass — live in preview and export" },
  vignette: { label: "Vignette", tip: "Cinematic edge darkening — live in preview and export" },
  rgbsplit: { label: "RGB Split", tip: "Chromatic aberration — live clip FX in preview and export" },
  echo: { label: "Echo", tip: "Ghost motion trails — live clip FX in preview and export" },
  magicMask: { label: "MagicMask", tip: "True moving-video AI Subject Matting (DirectML GPU) — isolates moving person/subject over blurred background" },
  textBehind: { label: "Text Behind", tip: "1-Click Text Behind Subject — sandwiches bold headline behind the moving person (preview & export)" },
  blurMask: { label: "Face/Blur Mask", tip: "Open Find & Hide to track & blur faces or objects" },
  scene3D: { label: "Scene3D", tip: "3D Title card stage — render straight onto timeline" },
};

export const FusionNodeEditorPanel: React.FC = () => {
  const { editStore, activeClipEffects, primarySelectedClipId, selectedPipOverlayId, commandBus, setCanvasMode } = useEditor();
  const [graph, setGraph] = useState<EngineVfxNodeGraph>(createInitialGraph);
  const [selectedNodeId, setSelectedNodeId] = useState<string>("in_1");
  const [compileMsg, setCompileMsg] = useState<string | null>(null);
  const [show3D, setShow3D] = useState(true);
  const [title3D, setTitle3D] = useState("BRIEFCAST 3D");
  const [particles3D, setParticles3D] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<EngineFootageSearchHit[]>([]);
  const [searchDone, setSearchDone] = useState(false);
  const capture3DRef = useRef<(() => string | null) | null>(null);
  const magicMaskJobKey = selectedPipOverlayId ?? (activeClipEffects?.id ? `magicmask_${activeClipEffects.id}` : "magicmask_clip");
  const magicMaskJob = useBackgroundJob(magicMaskJobKey);

  // Active clip and its output time span [outStart, outEnd]
  const activeClipInfo = useMemo(() => {
    const targetId = activeClipEffects?.id ?? primarySelectedClipId ?? editStore.clips[0]?.id;
    let cursor = 0;
    for (let i = 0; i < editStore.clips.length; i++) {
      const c = editStore.clips[i];
      const dur = clipOutputDuration(c);
      if (c.id === targetId) {
        return { clip: c, index: i, outStart: cursor, outEnd: cursor + dur };
      }
      cursor += dur;
    }
    return null;
  }, [editStore.clips, activeClipEffects?.id, primarySelectedClipId]);

  const selectedNode = useMemo(
    () => graph.nodes.find((n) => n.id === selectedNodeId) ?? graph.nodes[0],
    [graph.nodes, selectedNodeId]
  );

  // Sync enabled Fusion VFX nodes directly to live preview & FFmpeg export on the active clip.
  const syncGraphToTimeline = (nextGraph: EngineVfxNodeGraph) => {
    if (!activeClipInfo) return;
    const { clip, outStart, outEnd } = activeClipInfo;
    const layerName = `${FUSION_LAYER_PREFIX}${clip.id.slice(0, 8)}`;
    const existingLayer = editStore.adjustmentLayers.find((l) => l.name === layerName);

    let blurPx = 0;
    let glowIntensity = 0;
    let vignette = 0;
    let clipFx: { kind: ClipFxKind; intensity: number } | undefined;

    for (const node of nextGraph.nodes) {
      if (!node.enabled) continue;
      const op = node.op;
      if (op.op === "blur") {
        blurPx += Number(op.radiusPx ?? 8);
      } else if (op.op === "glow") {
        glowIntensity += Number(op.intensity ?? 0.55);
      } else if (op.op === "vignette") {
        vignette = Math.min(1, vignette + Number(op.intensity ?? 0.5));
      } else if (op.op === "rgbsplit") {
        clipFx = { kind: "rgbsplit", intensity: Math.max(0.05, Math.min(1, Number(op.intensity ?? 0.6))) };
      } else if (op.op === "echo") {
        clipFx = { kind: "echo", intensity: Math.max(0.05, Math.min(1, Number(op.intensity ?? 0.6))) };
      }
    }

    const hasAdjEffect = blurPx > 0.1 || glowIntensity > 0.01 || vignette > 0.01;
    if (hasAdjEffect) {
      const patch = {
        name: layerName,
        blur: blurPx > 0.1 ? Math.min(0.05, blurPx / 1080) : undefined,
        brightness: glowIntensity > 0.01 ? 1 + Math.min(0.45, glowIntensity * 0.28) : undefined,
        contrast: glowIntensity > 0.01 ? 1 + Math.min(0.3, glowIntensity * 0.18) : undefined,
        saturation: glowIntensity > 0.01 ? 1 + Math.min(0.35, glowIntensity * 0.22) : undefined,
        vignette: vignette > 0.01 ? vignette : undefined,
        opacity: 1,
      };
      if (existingLayer) {
        editStore.updateAdjustmentLayer(existingLayer.id, patch);
      } else {
        editStore.addAdjustmentLayer(outStart, outEnd, patch);
      }
    } else if (existingLayer) {
      editStore.deleteAdjustmentLayer(existingLayer.id);
    }

    // Apply clip-level VFX (RGB Split / Echo) if present or clear if previously set by Fusion.
    if (clipFx) {
      editStore.updateClipEffects(clip.id, { fx: clipFx });
    } else if (clip.fx && (clip.fx.kind === "rgbsplit" || clip.fx.kind === "echo")) {
      const hadFxInGraph = graph.nodes.some((n) => n.op.op === "rgbsplit" || n.op.op === "echo");
      if (hadFxInGraph) editStore.updateClipEffects(clip.id, { fx: undefined });
    }
  };

  const commitGraph = (nextGraph: EngineVfxNodeGraph) => {
    setGraph(nextGraph);
    syncGraphToTimeline(nextGraph);
  };

  const relayoutGraph = (nodes: EngineVfxNode[]): { nodes: EngineVfxNode[]; edges: EngineVfxNodeGraph["edges"] } => {
    const laidOut = nodes.map((n, idx) => ({
      ...n,
      x: 12 + idx * 82,
      y: idx === 0 || idx === nodes.length - 1 ? 42 : 42 + ((idx % 2 === 0 ? -1 : 1) * 12),
    }));
    const edges: EngineVfxNodeGraph["edges"] = [];
    for (let i = 0; i + 1 < laidOut.length; i++) {
      edges.push({ fromNode: laidOut[i].id, toNode: laidOut[i + 1].id, toPort: "input" });
    }
    return { nodes: laidOut, edges };
  };

  const insertNodeBeforeOut = (kind: AddableOpKind) => {
    if (kind === "magicMask") {
      // True moving-video MagicMask via local DirectML/ONNX Robust Video Matting (RVM):
      // isolates the moving person/subject across the entire clip into a synced alpha video layer
      // (never a static freeze-frame!). Runs in the background so you can keep editing.
      const selectedPip = selectedPipOverlayId
        ? editStore.pipOverlays.find((p) => p.id === selectedPipOverlayId)
        : null;
      if (selectedPip) {
        setCompileMsg("Running moving-video MagicMask on selected video layer in background...");
        void removeBackground(selectedPip.id, selectedPip.sourcePath, (cutoutPath) => {
          editStore.updatePipOverlayContent(selectedPip.id, {
            cutout: { path: cutoutPath, sourcePath: selectedPip.sourcePath },
          });
          setCompileMsg("MagicMask applied to moving video layer.");
        });
        return;
      }
      if (!activeClipInfo) {
        setCompileMsg("Open a video clip first to run MagicMask.");
        return;
      }
      const { clip, outStart, outEnd } = activeClipInfo;
      const clipDur = Math.max(0.2, clip.end - clip.start);
      const srcDur = editStore.getSourceDuration(clip.sourcePath) ?? clip.end;
      const jobKey = `magicmask_${clip.id}`;
      setCompileMsg("Running moving-video MagicMask in background — keep editing while it processes...");
      void removeBackground(jobKey, clip.sourcePath, (cutoutPath) => {
        // Place a subtle background blur adjustment layer behind the moving foreground subject,
        // then add the synced full-frame transparent-alpha cutout video layer (muted so audio
        // doesn't double) that moves frame-for-frame with the live video.
        const bgLayerName = `MagicMask BG · ${clip.id.slice(0, 8)}`;
        if (!editStore.adjustmentLayers.some((l) => l.name === bgLayerName)) {
          editStore.addAdjustmentLayer(outStart, outEnd, {
            name: bgLayerName,
            blur: 0.012,
            brightness: 0.85,
            opacity: 1,
          });
        }
        const pipId = editStore.addPipOverlay(
          clip.sourcePath,
          Math.max(srcDur, clip.end),
          0,
          0,
          1,
          1,
          outStart,
          Math.min(outEnd, outStart + clipDur)
        );
        if (pipId) {
          editStore.updatePipOverlayContent(pipId, {
            cutout: { path: cutoutPath, sourcePath: clip.sourcePath },
            muted: true,
            volume: 0,
            aboveText: true,
          });
        }
        setCompileMsg("Moving-video MagicMask applied: live subject isolated over blurred background.");
      });
      return;
    }
    if (kind === "textBehind") {
      void commandBus
        .dispatch({ type: "fx.textBehindSubject", text: title3D.trim() || "BEHIND YOU" }, "ui")
        .then((res) => {
          const msg =
            (res.data as { summary?: string } | undefined)?.summary ??
            res.error ??
            "Text Behind Subject started.";
          setCompileMsg(msg);
        });
      return;
    }
    if (kind === "blurMask") {
      setCanvasMode("find-hide");
      setCompileMsg("Opened Find & Hide face/object blur mask tool on the canvas.");
      return;
    }
    if (kind === "scene3D") {
      setShow3D(true);
    }
    const outIdx = graph.nodes.findIndex((n) => n.op.op === "mediaOut");
    if (outIdx < 0) return;
    const id = `n_${Date.now()}`;
    const opMap: Record<Exclude<AddableOpKind, "magicMask" | "textBehind" | "blurMask">, Record<string, unknown>> = {
      blur: { op: "blur", radiusPx: 10 },
      glow: { op: "glow", threshold: 0.7, radiusPx: 14, intensity: 0.65 },
      vignette: { op: "vignette", intensity: 0.55 },
      rgbsplit: { op: "rgbsplit", intensity: 0.55 },
      echo: { op: "echo", intensity: 0.55 },
      scene3D: { op: "scene3D", cameraFovDeg: 45, cameraPos: [0, 0, 4], text3d: title3D, particlesEnabled: particles3D },
    };
    const newNode: EngineVfxNode = {
      id,
      label: NODE_META[kind].label,
      x: 0,
      y: 42,
      enabled: true,
      op: opMap[kind],
    };
    const nextList = [...graph.nodes];
    nextList.splice(outIdx, 0, newNode);
    const { nodes, edges } = relayoutGraph(nextList);
    commitGraph({ ...graph, nodes, edges });
    setSelectedNodeId(id);
    setCompileMsg(`Applied ${NODE_META[kind].label} live to Clip ${(activeClipInfo?.index ?? 0) + 1}`);
  };

  const deleteNode = (id: string) => {
    const node = graph.nodes.find((n) => n.id === id);
    if (!node || node.op.op === "mediaIn" || node.op.op === "mediaOut") return;
    const remaining = graph.nodes.filter((n) => n.id !== id);
    const { nodes, edges } = relayoutGraph(remaining);
    commitGraph({ ...graph, nodes, edges });
    if (selectedNodeId === id) setSelectedNodeId(nodes[0]?.id ?? "in_1");
  };

  const toggleNodeEnabled = (id: string) => {
    const node = graph.nodes.find((n) => n.id === id);
    if (!node || node.op.op === "mediaIn" || node.op.op === "mediaOut") return;
    commitGraph({
      ...graph,
      nodes: graph.nodes.map((n) => (n.id === id ? { ...n, enabled: !n.enabled } : n)),
    });
  };

  const updateNodeOp = (id: string, patch: Record<string, unknown>) => {
    commitGraph({
      ...graph,
      nodes: graph.nodes.map((n) => (n.id === id ? { ...n, op: { ...n.op, ...patch } } : n)),
    });
  };

  const resetGraph = () => {
    const fresh = createInitialGraph();
    commitGraph(fresh);
    setSelectedNodeId("in_1");
    setCompileMsg("Cleared Fusion VFX nodes on this clip.");
  };

  const handleValidateDag = async () => {
    try {
      const plan = await engineVfxCompileGraph(graph);
      setCompileMsg(`Valid DAG · ${plan.activeNodeCount} active · ${plan.executionOrder.join(" → ")}`);
    } catch (err) {
      setCompileMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAdd3DTitleToTimeline = () => {
    const png = capture3DRef.current?.();
    if (!png) {
      setCompileMsg("3D canvas is still initializing — try again in a moment.");
      return;
    }
    const now = getPlayheadOutputTime();
    const total = editStore.clips.reduce((acc, c) => acc + clipOutputDuration(c), 0);
    const start = Math.max(0, Math.min(now, Math.max(0, total - 0.5)));
    const end = Math.min(Math.max(total, start + 3), start + 3.5);
    const id = editStore.addImageOverlay(png, 0.2, 0.18, 0.6, 0.6, start, end);
    if (id) {
      setCompileMsg(`Added "${title3D || "3D Title"}" overlay at ${start.toFixed(1)}s`);
    }
  };

  const handleVisionSearch = async () => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits([]);
      setSearchDone(false);
      return;
    }

    const moments: Array<{
      id: string;
      sourcePath: string;
      startTicks: number;
      endTicks: number;
      transcript: string;
      tags: string[];
    }> = [];

    // 1. Chapters
    for (const ch of editStore.chapters) {
      moments.push({
        id: `ch_${ch.id}`,
        sourcePath: ch.sourcePath,
        startTicks: secondsToTicks(ch.sourceTime),
        endTicks: secondsToTicks(ch.sourceTime + 5),
        transcript: `Chapter: ${ch.label}`,
        tags: ["chapter"],
      });
    }
    // 2. Markers
    for (const m of editStore.markers) {
      moments.push({
        id: `mk_${m.id}`,
        sourcePath: editStore.clips[0]?.sourcePath ?? "",
        startTicks: secondsToTicks(m.time),
        endTicks: secondsToTicks(m.time + 2),
        transcript: `Marker: ${m.label}`,
        tags: ["marker", m.color],
      });
    }
    // 3. Spoken captions / transcripts
    const captionLines = buildCaptionLines(editStore.clips, editStore.captions);
    for (let i = 0; i < captionLines.length; i++) {
      const line = captionLines[i];
      const text = line.words.map((w) => w.text).join(" ").trim();
      if (!text) continue;
      moments.push({
        id: `cap_${i}`,
        sourcePath: editStore.clips[0]?.sourcePath ?? "",
        startTicks: secondsToTicks(line.start),
        endTicks: secondsToTicks(line.end),
        transcript: text,
        tags: ["speech", "caption"],
      });
    }
    // 4. Text overlays
    for (const ov of editStore.textOverlays) {
      if (!ov.text.trim()) continue;
      moments.push({
        id: `txt_${ov.id}`,
        sourcePath: editStore.clips[0]?.sourcePath ?? "",
        startTicks: secondsToTicks(ov.startTime),
        endTicks: secondsToTicks(ov.endTime),
        transcript: `Text: ${ov.text.trim()}`,
        tags: ["text", "title"],
      });
    }
    // 5. Clips & effect tags (e.g. filename, zoom, blur, grade)
    let cursor = 0;
    for (let i = 0; i < editStore.clips.length; i++) {
      const c = editStore.clips[i];
      const dur = clipOutputDuration(c);
      const name = c.sourcePath.split(/[\\/]/).pop() ?? `Clip ${i + 1}`;
      const tags = [
        "clip",
        c.kenBurns?.preset ?? "",
        c.fx?.kind ?? "",
        c.grade ? "grade color" : "",
      ].filter(Boolean);
      moments.push({
        id: `clip_${c.id}`,
        sourcePath: c.sourcePath,
        startTicks: secondsToTicks(cursor),
        endTicks: secondsToTicks(cursor + dur),
        transcript: `Clip ${i + 1}: ${name}${c.kenBurns ? ` (${c.kenBurns.preset})` : ""}`,
        tags,
      });
      cursor += dur;
    }
    // 6. Tracked face/object blurs
    editStore.blurOverlays.forEach((b, i) => {
      moments.push({
        id: `blur_${b.id}`,
        sourcePath: editStore.clips[0]?.sourcePath ?? "",
        startTicks: secondsToTicks(b.startTime),
        endTicks: secondsToTicks(b.endTime),
        transcript: `Blur #${i + 1} (${b.shape})`,
        tags: ["blur", "face", "hide", "privacy"],
      });
    });

    const localSearch = (): EngineFootageSearchHit[] => {
      const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
      return moments
        .map((m) => {
          const hay = `${m.transcript} ${m.tags.join(" ")}`.toLowerCase();
          const matchedTerms: string[] = [];
          for (const t of terms) {
            if (hay.includes(t)) matchedTerms.push(t);
          }
          return { moment: m, score: matchedTerms.length, matchedTerms };
        })
        .filter((h) => h.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, 10);
    };

    try {
      await engineVisionIndexFootage(moments);
      const hits = await engineVisionSearchFootage(q, 10);
      setSearchHits(hits.length > 0 ? hits : localSearch());
    } catch {
      setSearchHits(localSearch());
    }
    setSearchDone(true);
  };

  const canEditSelected =
    selectedNode && selectedNode.op.op !== "mediaIn" && selectedNode.op.op !== "mediaOut";

  return (
    <div className="flex flex-col gap-3 p-2.5 text-white/90 text-xs">
      {/* Fusion Node Graph Header */}
      <div className="flex items-center justify-between gap-1">
        <span className="text-[10px] uppercase tracking-wider text-blue-300 font-semibold">
          Live VFX Nodes{activeClipInfo ? ` · Clip ${activeClipInfo.index + 1}` : ""}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => void handleValidateDag()}
            title="Validate VFX DAG in Rust engine"
            className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-200 text-[10px]"
          >
            <IoCheckmarkCircleOutline size={11} />
            Verify
          </button>
          <button
            type="button"
            onClick={resetGraph}
            title="Clear all Fusion VFX nodes on this clip"
            className="p-1 rounded bg-white/5 hover:bg-white/15 text-white/60 hover:text-white"
          >
            <IoRefreshOutline size={11} />
          </button>
        </div>
      </div>

      {/* Add VFX Node Palette */}
      <div className="flex flex-wrap gap-1">
        {(Object.keys(NODE_META) as AddableOpKind[]).map((k) => (
          <button
            key={k}
            type="button"
            title={NODE_META[k].tip}
            onClick={() => insertNodeBeforeOut(k)}
            className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/15 text-[10px] text-white/85"
          >
            <IoAddOutline size={10} />
            {NODE_META[k].label}
          </button>
        ))}
      </div>

      {/* Interactive Node Flow Viewport */}
      <div className="relative h-28 rounded-lg bg-[#0b0d12] ring-1 ring-white/10 overflow-x-auto overflow-y-hidden select-none">
        <svg className="absolute inset-0 w-full h-full pointer-events-none" style={{ minWidth: Math.max(260, graph.nodes.length * 86) }}>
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
          const removable = node.op.op !== "mediaIn" && node.op.op !== "mediaOut";
          return (
            <div
              key={node.id}
              style={{ left: node.x, top: node.y }}
              className={`absolute w-[68px] h-7 rounded px-1 text-[10px] font-medium flex items-center justify-between gap-0.5 transition-colors ${
                !node.enabled
                  ? "bg-neutral-900/80 text-white/35 ring-1 ring-white/10 line-through"
                  : active
                    ? "bg-blue-500/30 text-blue-100 ring-1 ring-blue-400"
                    : "bg-neutral-800/95 text-white/80 ring-1 ring-white/15 hover:bg-neutral-700"
              }`}
            >
              <button
                type="button"
                onClick={() => setSelectedNodeId(node.id)}
                className="truncate flex-1 text-left"
              >
                {node.label}
              </button>
              {removable && (
                <button
                  type="button"
                  title="Remove node"
                  onClick={() => deleteNode(node.id)}
                  className="text-white/45 hover:text-red-300 shrink-0"
                >
                  <IoCloseOutline size={11} />
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Selected VFX Node Live Controls */}
      {canEditSelected && (
        <div className="flex flex-col gap-2 p-2 rounded-lg bg-white/[0.04] ring-1 ring-white/10">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-medium text-blue-200">{selectedNode.label} Controls</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => toggleNodeEnabled(selectedNode.id)}
                title={selectedNode.enabled ? "Bypass node" : "Enable node"}
                className="p-1 rounded bg-white/5 hover:bg-white/15 text-white/75"
              >
                {selectedNode.enabled ? <IoEyeOutline size={12} /> : <IoEyeOffOutline size={12} />}
              </button>
              <button
                type="button"
                onClick={() => deleteNode(selectedNode.id)}
                title="Delete node"
                className="p-1 rounded bg-red-500/15 hover:bg-red-500/25 text-red-300"
              >
                <IoCloseOutline size={12} />
              </button>
            </div>
          </div>

          {selectedNode.op.op === "blur" && (
            <label className="flex items-center justify-between gap-2 text-[10px] text-white/70">
              <span>Radius</span>
              <input
                type="range"
                min={0}
                max={36}
                step={1}
                value={Number(selectedNode.op.radiusPx ?? 10)}
                onChange={(e) => updateNodeOp(selectedNode.id, { radiusPx: Number(e.target.value) })}
                className="flex-1 h-1 accent-blue-400"
              />
              <span className="font-mono w-8 text-right">{Number(selectedNode.op.radiusPx ?? 10)}px</span>
            </label>
          )}

          {(selectedNode.op.op === "glow" ||
            selectedNode.op.op === "vignette" ||
            selectedNode.op.op === "rgbsplit" ||
            selectedNode.op.op === "echo") && (
            <label className="flex items-center justify-between gap-2 text-[10px] text-white/70">
              <span>Intensity</span>
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.05}
                value={Number(selectedNode.op.intensity ?? 0.6)}
                onChange={(e) => updateNodeOp(selectedNode.id, { intensity: Number(e.target.value) })}
                className="flex-1 h-1 accent-blue-400"
              />
              <span className="font-mono w-8 text-right">
                {Math.round(Number(selectedNode.op.intensity ?? 0.6) * 100)}%
              </span>
            </label>
          )}
        </div>
      )}

      {magicMaskJob && (
        <div className="flex flex-col gap-1 p-2 rounded-lg bg-emerald-500/10 ring-1 ring-emerald-400/30 text-[10px]">
          <div className="flex items-center justify-between gap-2">
            <span className="text-emerald-200 truncate">
              {magicMaskJob.phase === "download"
                ? `Downloading MagicMask AI… ${Math.round(magicMaskJob.progress * 100)}%`
                : magicMaskJob.phase === "cutting"
                  ? `MagicMask matting video… ${Math.round(magicMaskJob.progress * 100)}%`
                  : magicMaskJob.message}
            </span>
            <button
              type="button"
              onClick={() => cancelBackgroundRemoval(magicMaskJobKey)}
              className="text-red-300 hover:text-red-200 shrink-0"
            >
              {magicMaskJob.phase === "error" ? "Dismiss" : "Cancel"}
            </button>
          </div>
          {magicMaskJob.phase !== "error" && (
            <div className="h-1 rounded-full bg-white/10 overflow-hidden">
              <div
                className="h-full bg-emerald-400 transition-[width]"
                style={{ width: `${Math.max(4, Math.round(magicMaskJob.progress * 100))}%` }}
              />
            </div>
          )}
        </div>
      )}

      {compileMsg && <p className="text-[10px] text-emerald-300/90 leading-snug">{compileMsg}</p>}

      {/* 3D Workspace Section (Three.js) */}
      <div className="flex flex-col gap-1.5 pt-2 border-t border-white/10">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-white/45 font-semibold">
            <IoCubeOutline size={12} />
            3D Scene Space
          </span>
          <div className="flex items-center gap-2">
            {show3D && (
              <label className="flex items-center gap-1 text-[10px] text-white/60 cursor-pointer">
                <input
                  type="checkbox"
                  checked={particles3D}
                  onChange={(e) => setParticles3D(e.target.checked)}
                  className="accent-blue-400"
                />
                Particles
              </label>
            )}
            <button
              type="button"
              onClick={() => setShow3D((v) => !v)}
              className="text-[10px] text-blue-300 hover:underline"
            >
              {show3D ? "Hide" : "Show"}
            </button>
          </div>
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
            <Scene3DPreviewCanvas
              titleText={title3D}
              particlesEnabled={particles3D}
              onCaptureReady={(fn) => {
                capture3DRef.current = fn;
              }}
            />
            <button
              type="button"
              onClick={handleAdd3DTitleToTimeline}
              className="w-full py-1.5 rounded-lg bg-blue-600/80 hover:bg-blue-500 text-white text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors"
            >
              <IoLayersOutline size={12} />
              Add 3D Title to Timeline
            </button>
          </>
        )}
      </div>

      {/* Briefcast Vision — Semantic Footage Search */}
      <div className="flex flex-col gap-1.5 pt-2 border-t border-white/10">
        <span className="text-[10px] uppercase tracking-wider text-white/45 font-semibold">
          Briefcast Vision · Footage Search
        </span>
        <div className="flex items-center gap-1">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void handleVisionSearch();
            }}
            placeholder="Search speech, clips, text, blurs, markers…"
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
        {searchDone && searchHits.length === 0 && (
          <p className="text-[10px] text-white/45">
            No matches for "{searchQuery.trim()}". Try searching clip names, "blur", "zoom", captions, or markers.
          </p>
        )}
        {searchHits.length > 0 && (
          <div className="flex flex-col gap-1 max-h-32 overflow-y-auto">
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
