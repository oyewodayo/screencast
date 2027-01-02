// src/editor/studio/ProColorPanel.tsx
//
// Pro Cinema Color Grading & Subject-Split Relighting Studio (DaVinci Resolve +
// Dehancer + Real-Time 60 fps Virtual Studio Relighting):
//   - Primary: Wide-Gamut ACEScct CST, Serial/Parallel/Layer/Outside Nodes + Key Gain,
//              Primary Wheels <-> Log Wheels, Exposure/Contrast/Pivot/Sat/Temp/Tint.
//   - Relight: 13 1-Click Cinematic Looks, Clip-Locked Auto-Normalize (CLEAN),
//              1-Click GPU RVM AI Subject Matte, Independent Subject/Room Grade +
//              Halo-Free Room Bokeh, Dual Rim Lights, Window-Pane Gobo, Practical Lamp,
//              Dual Neon Wash, and Selective Color Pop.
//   - Film:    Print Film Stocks (Kodak 2383/5219, Fuji 3513, CineStill 800T, Ilford HP5),
//              Subtractive Color Density, Halation, Pro-Mist Bloom, Animated Film Grain,
//              Gate Weave, Optical Vignette, and Split Toning.
//   - Curves:  Interactive RGB/Luma + 6 HSL Curves (Hue vs Hue/Sat/Lum, Lum/Sat curves).
//   - Qual/Win: HSL Qualifier (with Skin-Tone & Selective Pop presets + Highlight Matte)
//               and Spatial Power Windows (Ellipse/Rect/Linear + Paired Outside Node).
//   - Header & Footer: Hold-to-Compare, Split-Screen Wipe, Export 33^3 .cube LUT,
//               Multi-Still Gallery (Wipe / Apply / Shot Match), and Live Video Scopes.

import React, { useMemo, useRef, useState } from "react";
import {
  IoAddOutline,
  IoCameraOutline,
  IoCloseOutline,
  IoColorWandOutline,
  IoDownloadOutline,
  IoEyeOffOutline,
  IoEyeOutline,
  IoPersonOutline,
  IoRefreshOutline,
  IoSparklesOutline,
} from "react-icons/io5";
import { GRADE_BYPASS_EVENT } from "../../components/docker/ColorGradeControls";
import { useEditor } from "../EditorContext";
import {
  DEFAULT_HSL_QUALIFIER,
  DEFAULT_LOG_WHEELS,
  DEFAULT_POWER_WINDOW,
  DEFAULT_PRIMARY_GRADE,
  engineShotMatch,
  type EngineColorCurves,
  type EngineColorNode,
  type EngineColorNodeGraph,
  type EngineColorNodeKind,
  type EngineColorSpace,
  type EngineFrameColorStats,
  type EngineHslQualifier,
  type EngineLogWheels,
  type EnginePowerWindow,
  type EnginePrimaryGrade,
} from "../engineClient";
import {
  computeAutoCleanGain,
  computeFrameColorStats,
  hasActiveProGraph,
  isColorNodeActive,
  rgbToWheel,
  wheelToRgb,
} from "./proColorMath";
import { VideoScopesPanel } from "./VideoScopesPanel";
import { ColorCurvesEditor } from "./ColorCurvesEditor";
import { updateColorMonitorState, useColorMonitorState } from "./colorMonitorBus";
import {
  CINEMA_LOOK_PRESETS,
  createEmptyCinemaLook,
  DEFAULT_AUTO_CLEAN,
  DEFAULT_FILM_OPTICS,
  DEFAULT_NEON_WASH,
  DEFAULT_RIM_LIGHT,
  DEFAULT_ROOM_LAMP,
  DEFAULT_SELECTIVE_COLOR,
  DEFAULT_SPLIT_BRANCH,
  DEFAULT_SPLIT_TONE,
  DEFAULT_WINDOW_GOBO,
  hexToRgb01,
  PRINT_FILM_STOCKS,
  rgb01ToHex,
} from "../../utils/cinemaLooks";
import { hasGrade, hasLutCinemaGrade, hasSpatialCinemaGrade } from "../../utils/colorGrade";
import { gradeCubeForClip } from "../../utils/gradeLuts";
import {
  cancelBackgroundRemoval,
  removeBackground,
  useBackgroundJob,
} from "../../utils/backgroundRemoval";
import type { ClipCinemaLook, ClipGrade, PrintFilmStock } from "../../utils/videoEditTypes";

type ColorStudioTab = "primary" | "relight" | "film" | "curves" | "qualwin";

interface GrabbedStill {
  id: string;
  label: string;
  thumbDataUrl: string;
  stats: EngineFrameColorStats;
  gradeSnapshot: ClipGrade | undefined;
}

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
  serial: "Serial: stacks sequentially on top of the previous node.",
  parallel: "Parallel: blends evenly alongside neighboring parallel nodes.",
  layer: "Layer: composites directly over the previous node.",
  outside: "Outside: automatically grades the inverted matte of the previous Qualifier or Power Window.",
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

function triggerFileDownload(filename: string, text: string) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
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
        className="relative w-[76px] h-[76px] rounded-full ring-1 ring-white/25 cursor-crosshair select-none touch-none"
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
        className="w-[76px] h-1 accent-blue-400 cursor-pointer"
        title={`${label} brightness (${master >= 0 ? "+" : ""}${master.toFixed(2)})`}
      />
    </div>
  );
};

interface CompactSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format?: (v: number) => string;
  onChange: (v: number) => void;
}

const CompactSlider: React.FC<CompactSliderProps> = ({
  label,
  value,
  min,
  max,
  step,
  format,
  onChange,
}) => (
  <label className="flex items-center gap-2 text-[10px]">
    <span className="w-[72px] text-white/60 shrink-0 truncate">{label}</span>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      className="flex-1 h-1 accent-blue-400 cursor-pointer"
    />
    <span className="w-11 text-right font-mono text-white/75 tabular-nums shrink-0">
      {format ? format(value) : value.toFixed(2)}
    </span>
  </label>
);

export const ProColorPanel: React.FC = () => {
  const { editStore, activeClipEffects, primarySelectedClipId } = useEditor();
  const monitor = useColorMonitorState();

  const targetClip = useMemo(() => {
    const byId = (id: string | null | undefined) =>
      id ? editStore.clips.find((c) => c.id === id) : undefined;
    return byId(activeClipEffects?.id) ?? byId(primarySelectedClipId) ?? editStore.clips[0] ?? null;
  }, [editStore.clips, activeClipEffects?.id, primarySelectedClipId]);

  const clipIndex = targetClip ? editStore.clips.findIndex((c) => c.id === targetClip.id) : -1;
  const graph: EngineColorNodeGraph = targetClip?.grade?.proGraph ?? createDefaultGraph();
  const cinema: ClipCinemaLook = targetClip?.grade?.cinema ?? createEmptyCinemaLook();

  const [tab, setTab] = useState<ColorStudioTab>("relight");
  const [wheelMode, setWheelMode] = useState<"primary" | "log">("primary");
  const [splitEditTarget, setSplitEditTarget] = useState<"subject" | "room">("room");
  const [activeNodeId, setActiveNodeId] = useState<string>("node_1");
  const [stills, setStills] = useState<GrabbedStill[]>([]);
  const [status, setStatus] = useState<string | null>(null);

  const matteJobKey = targetClip ? `color_matte_${targetClip.id}` : "color_matte_none";
  const matteJob = useBackgroundJob(matteJobKey);

  const activeNode = graph.nodes.find((n) => n.id === activeNodeId) ?? graph.nodes[0];

  const commitGrade = (patch: Partial<ClipGrade>) => {
    if (!targetClip) return;
    const prevGrade = targetClip.grade ?? {};
    const nextGrade: ClipGrade = { ...prevGrade, ...patch };
    const cleanPro =
      nextGrade.proGraph && (hasActiveProGraph(nextGrade.proGraph) || nextGrade.proGraph.nodes.length > 1)
        ? nextGrade.proGraph
        : undefined;
    const cleanCinema =
      nextGrade.cinema && (hasSpatialCinemaGrade({ cinema: nextGrade.cinema }) || hasLutCinemaGrade({ cinema: nextGrade.cinema }))
        ? nextGrade.cinema
        : undefined;
    const finalGrade: ClipGrade = {
      ...nextGrade,
      proGraph: cleanPro,
      cinema: cleanCinema,
    };
    const keep = hasGrade(finalGrade) || !!cleanPro;
    editStore.updateClipEffects(targetClip.id, {
      grade: keep ? finalGrade : undefined,
    });
  };

  const commitGraph = (nextGraph: EngineColorNodeGraph) => {
    commitGrade({ proGraph: nextGraph });
  };

  const commitCinema = (nextCinema: ClipCinemaLook) => {
    commitGrade({ cinema: nextCinema });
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

  const updateLogWheels = (patch: Partial<EngineLogWheels>) => {
    updateActiveNode({
      logWheels: { ...(activeNode.logWheels ?? DEFAULT_LOG_WHEELS), ...patch },
    });
  };

  const updateCurves = (nextCurves: EngineColorCurves) => {
    updateActiveNode({ curves: nextCurves });
  };

  const updateQualifier = (patch: Partial<EngineHslQualifier>) => {
    updateActiveNode({
      qualifier: { ...(activeNode.qualifier ?? DEFAULT_HSL_QUALIFIER), ...patch },
    });
  };

  const updateWindow = (patch: Partial<EnginePowerWindow>) => {
    updateActiveNode({
      window: { ...(activeNode.window ?? DEFAULT_POWER_WINDOW), ...patch },
    });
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
    return id;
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
    if (!targetClip) return;
    editStore.updateClipEffects(targetClip.id, { grade: undefined });
    setActiveNodeId("node_1");
    updateColorMonitorState({ overlayMode: "none", wipeEnabled: false, wipeStillDataUrl: null, wipeStillLabel: null });
    setStatus("Reset all color grades and relighting on this clip.");
  };

  const setBypass = (on: boolean) => {
    window.dispatchEvent(new CustomEvent(GRADE_BYPASS_EVENT, { detail: on }));
  };

  // Sample raw or graded video frame for Still Grab, Auto-CLEAN, and Shot Match
  const sampleVideoFrame = (
    preferGraded: boolean,
    w = 96,
    h = 54
  ): { rgba: Uint8ClampedArray; dataUrl: string } | null => {
    const gradeCanvas = preferGraded
      ? document.querySelector<HTMLCanvasElement>(".video-container canvas[data-grade-canvas]")
      : null;
    const useCanvas =
      gradeCanvas && gradeCanvas.style.display !== "none" && gradeCanvas.width > 0 && gradeCanvas.height > 0;
    const video = document.querySelector<HTMLVideoElement>(".video-container video");
    const source: HTMLCanvasElement | HTMLVideoElement | null = useCanvas ? gradeCanvas : video;
    if (!source) return null;
    if (source instanceof HTMLVideoElement && (source.readyState < 2 || source.videoWidth === 0)) {
      return null;
    }
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(source, 0, 0, w, h);
    const rgba = ctx.getImageData(0, 0, w, h).data;
    return { rgba, dataUrl: c.toDataURL("image/jpeg", 0.85) };
  };

  const handleGrabStill = () => {
    const sampled = sampleVideoFrame(true, 160, 90);
    if (!sampled) {
      setStatus("Play or seek to a visible video frame first.");
      return;
    }
    const stats = computeFrameColorStats(sampled.rgba);
    const next: GrabbedStill = {
      id: `still_${Date.now()}`,
      label: `Still ${stills.length + 1}`,
      thumbDataUrl: sampled.dataUrl,
      stats,
      gradeSnapshot: targetClip?.grade ? JSON.parse(JSON.stringify(targetClip.grade)) : undefined,
    };
    setStills((prev) => [next, ...prev].slice(0, 8));
    setStatus(`Captured ${next.label} — click Wipe, Apply, or Shot Match on any clip.`);
  };

  const handleShotMatch = async (still: GrabbedStill) => {
    const cur = sampleVideoFrame(false, 64, 36);
    if (!cur) {
      setStatus("Video frame not ready for Shot Match.");
      return;
    }
    try {
      const matched = await engineShotMatch(computeFrameColorStats(cur.rgba), still.stats);
      updateActiveNode({ primary: matched });
      setStatus(`Auto Shot Match from ${still.label} applied (ACEScct log space).`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExportCube = async () => {
    if (!targetClip?.grade) return;
    try {
      const cube = await gradeCubeForClip(targetClip.grade);
      if (!cube) {
        setStatus("Adjust a primary, curve, or print stock first to export a .cube LUT.");
        return;
      }
      const base = (targetClip.sourcePath.split(/[\\/]/).pop() ?? "clip").replace(/\.[^.]+$/, "");
      triggerFileDownload(`${base}_briefcast_grade.cube`, cube);
      setStatus(`Exported 33³ .cube LUT (${base}_briefcast_grade.cube) — ready for Resolve / Premiere / cameras.`);
    } catch (err) {
      setStatus(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRunAutoClean = () => {
    const raw = sampleVideoFrame(false, 96, 54);
    const currentClean = cinema.autoClean ?? DEFAULT_AUTO_CLEAN;
    const gain = raw
      ? computeAutoCleanGain(raw.rgba, currentClean.targetP95, currentClean.wbStrength)
      : ([1, 1, 1] as [number, number, number]);
    commitCinema({
      ...cinema,
      autoClean: {
        ...currentClean,
        enabled: true,
        lockedGainRgb: gain,
      },
    });
    setStatus(
      `Locked CLEAN normalization across clip (R×${gain[0].toFixed(2)}, G×${gain[1].toFixed(2)}, B×${gain[2].toFixed(2)}) — zero flicker.`
    );
  };

  const handleApplyCinemaPreset = (presetId: string) => {
    const preset = CINEMA_LOOK_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    // Compute clip-locked CLEAN gain once if not already locked
    let lockedGainRgb = cinema.autoClean?.lockedGainRgb;
    if (!lockedGainRgb) {
      const raw = sampleVideoFrame(false, 96, 54);
      if (raw) {
        lockedGainRgb = computeAutoCleanGain(raw.rgba, 0.74, 0.25);
      }
    }
    const next = preset.build({
      mattePath: cinema.subjectSplit?.mattePath,
      sourcePath: cinema.subjectSplit?.sourcePath ?? targetClip?.sourcePath,
      lockedGainRgb,
    });
    // Keep existing print stock / density if user already chose one
    commitCinema({
      ...next,
      printStock: cinema.printStock,
      colorDensity: cinema.colorDensity,
      splitTone: cinema.splitTone,
    });
    if (preset.needsMatte && !cinema.subjectSplit?.mattePath) {
      setStatus(
        `Applied "${preset.name}" live at 60 fps! Click "Generate AI Subject Matte" for exact per-frame hair & silhouette separation.`
      );
    } else {
      setStatus(`Applied "${preset.name}" live at 60 fps.`);
    }
  };

  const handleGenerateSubjectMatte = () => {
    if (!targetClip) return;
    setStatus("Running local GPU RVM Subject Matting in background — keep editing while it tracks every frame…");
    void removeBackground(matteJobKey, targetClip.sourcePath, (cutoutPath) => {
      const latestClip = editStore.clips.find((c) => c.id === targetClip.id);
      const latestCinema = latestClip?.grade?.cinema ?? cinema;
      editStore.updateClipEffects(targetClip.id, {
        grade: {
          ...(latestClip?.grade ?? {}),
          cinema: {
            ...latestCinema,
            subjectSplit: {
              ...(latestCinema.subjectSplit ?? {
                enabled: true,
                subject: { ...DEFAULT_SPLIT_BRANCH },
                room: { ...DEFAULT_SPLIT_BRANCH },
                roomBokeh: 0,
              }),
              enabled: true,
              mattePath: cutoutPath,
              sourcePath: targetClip.sourcePath,
            },
          },
        },
      });
      setStatus("GPU RVM Subject Matte ready! Subject/Room grades, Rim Lights, Gobos & Bokeh are now frame-locked to your silhouette.");
    });
  };

  const handleOneClickSelectivePopNode = () => {
    const q = activeNode.qualifier ?? {
      ...DEFAULT_HSL_QUALIFIER,
      enabled: true,
      hueCenterDeg: 335,
      hueWidthDeg: 28,
      hueSoftnessDeg: 14,
      satMin: 0.2,
    };
    const updatedNodes = graph.nodes.map((n) =>
      n.id === activeNode.id
        ? {
            ...n,
            qualifier: { ...q, enabled: true },
            primary: { ...n.primary, saturation: Math.max(1.4, n.primary.saturation) },
          }
        : n
    );
    const outId = `node_out_${Date.now()}`;
    updatedNodes.push({
      id: outId,
      label: `${String(updatedNodes.length + 1).padStart(2, "0")} Outside B&W`,
      kind: "outside",
      enabled: true,
      keyOutputGain: 1,
      primary: { ...DEFAULT_PRIMARY_GRADE, saturation: 0, exposure: -0.25 },
      parentId: activeNode.id,
    });
    commitGraph({ ...graph, nodes: updatedNodes });
    setStatus("Created Qualifier + Outside B&W node pair — drag Hue Center to isolate any color.");
  };

  if (!targetClip) {
    return (
      <div className="p-4 text-xs text-white/50">
        Open or add a video clip on the timeline to open the Pro Color &amp; Relight Studio.
      </div>
    );
  }

  const clipName = targetClip.sourcePath.split(/[\\/]/).pop() ?? "Clip";
  const hasAnyActiveGrade = hasGrade(targetClip.grade);
  const split = cinema.subjectSplit ?? {
    enabled: false,
    subject: { ...DEFAULT_SPLIT_BRANCH },
    room: { ...DEFAULT_SPLIT_BRANCH },
    roomBokeh: 0,
  };
  const activeBranch = splitEditTarget === "subject" ? split.subject : split.room;
  const rimL = cinema.rimLights?.left ?? { ...DEFAULT_RIM_LIGHT, color: [0.18, 0.35, 0.7] as [number, number, number] };
  const rimR = cinema.rimLights?.right ?? { ...DEFAULT_RIM_LIGHT, color: [0.95, 0.57, 0.21] as [number, number, number] };
  const lamp = cinema.roomLight?.lamp ?? { ...DEFAULT_ROOM_LAMP };
  const neon = cinema.roomLight?.neonWash ?? { ...DEFAULT_NEON_WASH };
  const gobo = cinema.roomLight?.windowGobo ?? { ...DEFAULT_WINDOW_GOBO };
  const sel = cinema.selectiveColor ?? { ...DEFAULT_SELECTIVE_COLOR };
  const optics = cinema.filmOptics ?? { ...DEFAULT_FILM_OPTICS };
  const splitTone = cinema.splitTone ?? { ...DEFAULT_SPLIT_TONE };
  const logWheels = activeNode.logWheels ?? DEFAULT_LOG_WHEELS;
  const qualifier = activeNode.qualifier ?? DEFAULT_HSL_QUALIFIER;
  const pWindow = activeNode.window ?? DEFAULT_POWER_WINDOW;

  const updateBranch = (patch: Partial<typeof activeBranch>) => {
    commitCinema({
      ...cinema,
      subjectSplit: {
        ...split,
        enabled: true,
        [splitEditTarget]: { ...activeBranch, ...patch },
      },
    });
  };

  return (
    <div className="flex flex-col gap-2.5 p-2.5 text-white/90 text-xs">
      {/* Header: Active Clip + Compare + Export .cube + Reset */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="min-w-0">
          <div className="text-[10px] uppercase tracking-wider text-blue-300 font-semibold">
            Cinema Color · Clip {clipIndex + 1}
          </div>
          <div className="text-[11px] text-white/60 truncate">{clipName}</div>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {hasAnyActiveGrade && (
            <>
              <button
                type="button"
                onPointerDown={() => setBypass(true)}
                onPointerUp={() => setBypass(false)}
                onPointerLeave={() => setBypass(false)}
                title="Press and hold to compare against raw original footage"
                className="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/15 text-[10px] text-white/85 select-none"
              >
                Compare
              </button>
              <button
                type="button"
                onClick={() => void handleExportCube()}
                title="Export this clip's grade as an industry-standard 33³ .cube 3D LUT"
                className="p-1 rounded bg-white/10 hover:bg-white/15 text-emerald-300"
              >
                <IoDownloadOutline size={12} />
              </button>
            </>
          )}
          <button
            type="button"
            onClick={resetAll}
            title="Reset all color grades, curves, relighting & film optics on this clip"
            className="p-1 rounded bg-white/5 hover:bg-white/15 text-white/60 hover:text-white"
          >
            <IoRefreshOutline size={12} />
          </button>
        </div>
      </div>

      {/* 5 Pro Studio Sub-Tabs */}
      <div className="grid grid-cols-5 gap-0.5 bg-white/[0.06] p-0.5 rounded-lg">
        {(
          [
            { id: "relight", label: "Relight" },
            { id: "primary", label: "Primary" },
            { id: "film", label: "Film" },
            { id: "curves", label: "Curves" },
            { id: "qualwin", label: "Qual" },
          ] as const
        ).map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`py-1 rounded-md text-[10px] font-medium transition-colors ${
              tab === t.id
                ? "bg-blue-500/35 text-white shadow-sm ring-1 ring-blue-400/50"
                : "text-white/55 hover:text-white/90"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* ===================================================================== */}
      {/* TAB 1: RELIGHT STUDIO (13 LOOKS, CLEAN, RVM MATTE, RIM, GOBO, LAMPS) */}
      {/* ===================================================================== */}
      {tab === "relight" && (
        <div className="flex flex-col gap-2.5">
          {/* AI Subject Matte & Auto-CLEAN Action Bar */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-white/[0.04] ring-1 ring-white/10">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleGenerateSubjectMatte}
                disabled={!!matteJob && matteJob.phase !== "error"}
                className={`flex-1 flex items-center justify-center gap-1 py-1.5 px-2 rounded-md text-[10.5px] font-semibold transition-colors ${
                  split.mattePath
                    ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/40"
                    : "bg-blue-600 hover:bg-blue-500 text-white"
                }`}
              >
                <IoPersonOutline size={12} />
                {split.mattePath ? "AI Matte Locked ✓" : "AI Subject Matte"}
              </button>
              <button
                type="button"
                onClick={handleRunAutoClean}
                title="Analyze 95th-percentile exposure + 25% highlight white-balance and lock across clip (zero flicker)"
                className={`px-2 py-1.5 rounded-md text-[10.5px] font-medium transition-colors ${
                  cinema.autoClean?.enabled
                    ? "bg-amber-500/25 text-amber-200 ring-1 ring-amber-400/50"
                    : "bg-white/10 hover:bg-white/15 text-white/85"
                }`}
              >
                <IoSparklesOutline size={11} className="inline mr-1" />
                CLEAN
              </button>
            </div>
            {matteJob && (
              <div className="flex flex-col gap-1 pt-1">
                <div className="flex items-center justify-between text-[10px] text-sky-200">
                  <span>
                    {matteJob.phase === "download"
                      ? `Downloading RVM AI… ${Math.round(matteJob.progress * 100)}%`
                      : matteJob.phase === "cutting"
                        ? `Matting subject frames… ${Math.round(matteJob.progress * 100)}%`
                        : matteJob.message}
                  </span>
                  <button
                    type="button"
                    onClick={() => cancelBackgroundRemoval(matteJobKey)}
                    className="text-red-300 hover:text-red-200 underline"
                  >
                    {matteJob.phase === "error" ? "Dismiss" : "Cancel"}
                  </button>
                </div>
                {matteJob.phase !== "error" && (
                  <div className="w-full h-1 rounded bg-white/10 overflow-hidden">
                    <div
                      className="h-full bg-blue-400 transition-all"
                      style={{ width: `${Math.max(4, Math.round(matteJob.progress * 100))}%` }}
                    />
                  </div>
                )}
              </div>
            )}
            {cinema.autoClean?.enabled && (
              <div className="flex flex-col gap-1 pt-1 border-t border-white/10">
                <div className="flex items-center justify-between text-[9.5px] text-white/55">
                  <span>Clip-Locked CLEAN Base</span>
                  <button
                    type="button"
                    onClick={() => commitCinema({ ...cinema, autoClean: { ...cinema.autoClean!, enabled: false } })}
                    className="text-white/50 hover:text-white"
                  >
                    Off
                  </button>
                </div>
                <CompactSlider
                  label="Sat Boost"
                  value={cinema.autoClean.satBoost}
                  min={0.5}
                  max={1.8}
                  step={0.02}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => commitCinema({ ...cinema, autoClean: { ...cinema.autoClean!, satBoost: v } })}
                />
                <CompactSlider
                  label="Contrast"
                  value={cinema.autoClean.contrast}
                  min={0.7}
                  max={1.5}
                  step={0.02}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => commitCinema({ ...cinema, autoClean: { ...cinema.autoClean!, contrast: v } })}
                />
                <CompactSlider
                  label="Hi Rolloff"
                  value={cinema.autoClean.highlightRolloff}
                  min={0.55}
                  max={0.98}
                  step={0.01}
                  onChange={(v) => commitCinema({ ...cinema, autoClean: { ...cinema.autoClean!, highlightRolloff: v } })}
                />
              </div>
            )}
          </div>

          {/* 13 Signature Relight & Cinema Presets Grid */}
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] uppercase tracking-wider text-white/50 font-semibold">
                13 Cinema Relight Looks
              </span>
              {cinema.presetId && (
                <button
                  type="button"
                  onClick={() =>
                    commitCinema({
                      ...createEmptyCinemaLook(),
                      subjectSplit: {
                        enabled: false,
                        mattePath: split.mattePath,
                        sourcePath: split.sourcePath,
                        subject: { ...DEFAULT_SPLIT_BRANCH },
                        room: { ...DEFAULT_SPLIT_BRANCH },
                        roomBokeh: 0,
                      },
                      printStock: cinema.printStock,
                      colorDensity: cinema.colorDensity,
                      splitTone: cinema.splitTone,
                    })
                  }
                  className="text-[9.5px] text-white/50 hover:text-white"
                >
                  Clear Look
                </button>
              )}
            </div>
            <div className="grid grid-cols-3 gap-1">
              {CINEMA_LOOK_PRESETS.map((preset) => {
                const active = cinema.presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    title={`${preset.name}: ${preset.tagline}`}
                    onClick={() => handleApplyCinemaPreset(preset.id)}
                    className={`flex flex-col gap-1 p-1.5 rounded-md text-left transition-all ${
                      active
                        ? "bg-blue-500/25 ring-1 ring-blue-400 text-white"
                        : "bg-white/[0.04] hover:bg-white/[0.09] text-white/75 ring-1 ring-white/5"
                    }`}
                  >
                    <div
                      className="w-full h-3 rounded-sm"
                      style={{
                        background: `linear-gradient(90deg, ${preset.swatch[0]}, ${preset.swatch[1]}, ${preset.swatch[2]})`,
                      }}
                    />
                    <span className="text-[9.5px] font-medium truncate">{preset.shortName}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Independent Subject vs. Room Controls + Halo-Free Bokeh */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-black/40 ring-1 ring-white/10">
            <div className="flex items-center justify-between">
              <span className="text-[10px] uppercase tracking-wider text-white/50 font-semibold">
                Subject / Room Split
              </span>
              <div className="flex items-center gap-0.5 bg-white/5 rounded p-0.5">
                {(["room", "subject"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setSplitEditTarget(k)}
                    className={`px-2 py-0.5 rounded text-[9.5px] capitalize ${
                      splitEditTarget === k ? "bg-blue-500/35 text-white font-medium" : "text-white/55"
                    }`}
                  >
                    {k}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between text-[10px]">
              <span className="text-white/60 capitalize">{splitEditTarget} Tint</span>
              <input
                type="color"
                value={rgb01ToHex([
                  Math.min(1, activeBranch.tintRgb[0]),
                  Math.min(1, activeBranch.tintRgb[1]),
                  Math.min(1, activeBranch.tintRgb[2]),
                ])}
                onChange={(e) => updateBranch({ tintRgb: hexToRgb01(e.target.value) })}
                className="w-7 h-4 rounded bg-transparent cursor-pointer border-0"
              />
            </div>
            <CompactSlider
              label="Grey Mix"
              value={activeBranch.greyMix}
              min={0}
              max={1}
              step={0.02}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => updateBranch({ greyMix: v })}
            />
            <CompactSlider
              label="Gamma"
              value={activeBranch.gamma}
              min={0.5}
              max={2.0}
              step={0.02}
              onChange={(v) => updateBranch({ gamma: v })}
            />
            <CompactSlider
              label="Contrast"
              value={activeBranch.contrast}
              min={0.5}
              max={1.8}
              step={0.02}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => updateBranch({ contrast: v })}
            />
            <CompactSlider
              label="Saturation"
              value={activeBranch.saturation}
              min={0}
              max={2.0}
              step={0.02}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => updateBranch({ saturation: v })}
            />
            <CompactSlider
              label="Room Bokeh"
              value={split.roomBokeh}
              min={0}
              max={0.012}
              step={0.0004}
              format={(v) => `${(v * 1000).toFixed(1)}`}
              onChange={(v) => commitCinema({ ...cinema, subjectSplit: { ...split, enabled: true, roomBokeh: v } })}
            />
          </div>

          {/* Dual Synthetic Rim / Edge Lights */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-black/40 ring-1 ring-white/10">
            <span className="text-[10px] uppercase tracking-wider text-white/50 font-semibold">
              Synthetic Rim / Edge Lights
            </span>
            {(
              [
                { side: "left" as const, label: "Left Rim", spec: rimL },
                { side: "right" as const, label: "Right Rim", spec: rimR },
              ] as const
            ).map(({ side, label, spec }) => (
              <div key={side} className="flex flex-col gap-1 pt-1 border-t border-white/5 first:border-0 first:pt-0">
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-[10.5px] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={spec.enabled}
                      onChange={(e) =>
                        commitCinema({
                          ...cinema,
                          rimLights: {
                            left: rimL,
                            right: rimR,
                            [side]: { ...spec, enabled: e.target.checked },
                          },
                        })
                      }
                      className="accent-blue-500"
                    />
                    <span>{label}</span>
                  </label>
                  <input
                    type="color"
                    value={rgb01ToHex(spec.color)}
                    onChange={(e) =>
                      commitCinema({
                        ...cinema,
                        rimLights: {
                          left: rimL,
                          right: rimR,
                          [side]: { ...spec, enabled: true, color: hexToRgb01(e.target.value) },
                        },
                      })
                    }
                    className="w-7 h-4 rounded bg-transparent cursor-pointer border-0"
                  />
                </div>
                {spec.enabled && (
                  <>
                    <CompactSlider
                      label="Strength"
                      value={spec.strength}
                      min={0}
                      max={2}
                      step={0.05}
                      format={(v) => `${Math.round(v * 100)}%`}
                      onChange={(v) =>
                        commitCinema({
                          ...cinema,
                          rimLights: { left: rimL, right: rimR, [side]: { ...spec, strength: v } },
                        })
                      }
                    />
                    <CompactSlider
                      label="Edge Width"
                      value={spec.shiftX}
                      min={0.002}
                      max={0.025}
                      step={0.001}
                      format={(v) => `${(v * 100).toFixed(1)}%`}
                      onChange={(v) =>
                        commitCinema({
                          ...cinema,
                          rimLights: { left: rimL, right: rimR, [side]: { ...spec, shiftX: v } },
                        })
                      }
                    />
                  </>
                )}
              </div>
            ))}
          </div>

          {/* Virtual Room Lighting: Window-Pane Gobo, Practical Lamp, Neon Wash, Selective Pop */}
          <div className="flex flex-col gap-2 p-2 rounded-lg bg-black/40 ring-1 ring-white/10">
            <span className="text-[10px] uppercase tracking-wider text-white/50 font-semibold">
              Virtual Room Lights &amp; Gobos
            </span>

            {/* Window-Pane Gobo */}
            <div className="flex flex-col gap-1">
              <label className="flex items-center gap-1.5 text-[10.5px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={gobo.enabled}
                  onChange={(e) =>
                    commitCinema({
                      ...cinema,
                      roomLight: { lamp, neonWash: neon, windowGobo: { ...gobo, enabled: e.target.checked } },
                    })
                  }
                  className="accent-amber-500"
                />
                <span>Window-Pane Gobo (Sunbeams)</span>
              </label>
              {gobo.enabled && (
                <>
                  <CompactSlider
                    label="Lean Angle"
                    value={gobo.angleDeg}
                    min={-45}
                    max={45}
                    step={1}
                    format={(v) => `${Math.round(v)}°`}
                    onChange={(v) =>
                      commitCinema({ ...cinema, roomLight: { lamp, neonWash: neon, windowGobo: { ...gobo, angleDeg: v } } })
                    }
                  />
                  <CompactSlider
                    label="Pane Size"
                    value={gobo.paneW}
                    min={0.08}
                    max={0.35}
                    step={0.01}
                    format={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) =>
                      commitCinema({
                        ...cinema,
                        roomLight: { lamp, neonWash: neon, windowGobo: { ...gobo, paneW: v, paneH: v * 0.88 } },
                      })
                    }
                  />
                  <CompactSlider
                    label="Sunlit Mul"
                    value={gobo.insideMul}
                    min={1.0}
                    max={2.2}
                    step={0.04}
                    onChange={(v) =>
                      commitCinema({ ...cinema, roomLight: { lamp, neonWash: neon, windowGobo: { ...gobo, insideMul: v } } })
                    }
                  />
                  <CompactSlider
                    label="Shadow Mul"
                    value={gobo.outsideMul}
                    min={0.1}
                    max={0.95}
                    step={0.02}
                    onChange={(v) =>
                      commitCinema({ ...cinema, roomLight: { lamp, neonWash: neon, windowGobo: { ...gobo, outsideMul: v } } })
                    }
                  />
                </>
              )}
            </div>

            {/* Practical Room Lamp */}
            <div className="flex flex-col gap-1 pt-1.5 border-t border-white/10">
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-1.5 text-[10.5px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={lamp.enabled}
                    onChange={(e) =>
                      commitCinema({
                        ...cinema,
                        roomLight: { lamp: { ...lamp, enabled: e.target.checked }, neonWash: neon, windowGobo: gobo },
                      })
                    }
                    className="accent-orange-400"
                  />
                  <span>Practical Room Lamp</span>
                </label>
                <input
                  type="color"
                  value={rgb01ToHex(lamp.color)}
                  onChange={(e) =>
                    commitCinema({
                      ...cinema,
                      roomLight: { lamp: { ...lamp, enabled: true, color: hexToRgb01(e.target.value) }, neonWash: neon, windowGobo: gobo },
                    })
                  }
                  className="w-7 h-4 rounded bg-transparent cursor-pointer border-0"
                />
              </div>
              {lamp.enabled && (
                <>
                  <CompactSlider
                    label="Lamp X"
                    value={lamp.x}
                    min={0}
                    max={1}
                    step={0.01}
                    format={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) =>
                      commitCinema({ ...cinema, roomLight: { lamp: { ...lamp, x: v }, neonWash: neon, windowGobo: gobo } })
                    }
                  />
                  <CompactSlider
                    label="Lamp Y"
                    value={lamp.y}
                    min={0}
                    max={1}
                    step={0.01}
                    format={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) =>
                      commitCinema({ ...cinema, roomLight: { lamp: { ...lamp, y: v }, neonWash: neon, windowGobo: gobo } })
                    }
                  />
                  <CompactSlider
                    label="Radius"
                    value={lamp.radius}
                    min={0.08}
                    max={0.65}
                    step={0.01}
                    format={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) =>
                      commitCinema({ ...cinema, roomLight: { lamp: { ...lamp, radius: v }, neonWash: neon, windowGobo: gobo } })
                    }
                  />
                  <CompactSlider
                    label="Intensity"
                    value={lamp.intensity}
                    min={0}
                    max={2.5}
                    step={0.05}
                    format={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) =>
                      commitCinema({ ...cinema, roomLight: { lamp: { ...lamp, intensity: v }, neonWash: neon, windowGobo: gobo } })
                    }
                  />
                </>
              )}
            </div>

            {/* Dual Neon Gradient Wash */}
            <div className="flex flex-col gap-1 pt-1.5 border-t border-white/10">
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-1.5 text-[10.5px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={neon.enabled}
                    onChange={(e) =>
                      commitCinema({
                        ...cinema,
                        roomLight: { lamp, neonWash: { ...neon, enabled: e.target.checked }, windowGobo: gobo },
                      })
                    }
                    className="accent-pink-500"
                  />
                  <span>Dual Neon Wash</span>
                </label>
                <div className="flex items-center gap-1">
                  <input
                    type="color"
                    title="Left neon light color"
                    value={rgb01ToHex(neon.leftColor)}
                    onChange={(e) =>
                      commitCinema({
                        ...cinema,
                        roomLight: { lamp, neonWash: { ...neon, enabled: true, leftColor: hexToRgb01(e.target.value) }, windowGobo: gobo },
                      })
                    }
                    className="w-6 h-4 rounded bg-transparent cursor-pointer border-0"
                  />
                  <input
                    type="color"
                    title="Right neon light color"
                    value={rgb01ToHex(neon.rightColor)}
                    onChange={(e) =>
                      commitCinema({
                        ...cinema,
                        roomLight: { lamp, neonWash: { ...neon, enabled: true, rightColor: hexToRgb01(e.target.value) }, windowGobo: gobo },
                      })
                    }
                    className="w-6 h-4 rounded bg-transparent cursor-pointer border-0"
                  />
                </div>
              </div>
            </div>

            {/* Selective Color Pop ("Only the Pink") */}
            <div className="flex flex-col gap-1 pt-1.5 border-t border-white/10">
              <label className="flex items-center gap-1.5 text-[10.5px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={sel.enabled}
                  onChange={(e) =>
                    commitCinema({ ...cinema, selectiveColor: { ...sel, enabled: e.target.checked } })
                  }
                  className="accent-fuchsia-500"
                />
                <span>Selective Color Pop</span>
              </label>
              {sel.enabled && (
                <>
                  <div className="flex items-center gap-2 text-[10px]">
                    <span className="w-[72px] text-white/60 shrink-0">Target Hue</span>
                    <input
                      type="range"
                      min={0}
                      max={360}
                      step={1}
                      value={sel.hueCenterDeg}
                      onChange={(e) =>
                        commitCinema({ ...cinema, selectiveColor: { ...sel, hueCenterDeg: parseFloat(e.target.value) } })
                      }
                      className="flex-1 h-2 rounded cursor-pointer appearance-none"
                      style={{
                        background:
                          "linear-gradient(90deg, #ff3b30, #ffcc00, #34c759, #32ade6, #007aff, #af52de, #ff3b30)",
                      }}
                    />
                    <span className="w-11 text-right font-mono text-white/75">{Math.round(sel.hueCenterDeg)}°</span>
                  </div>
                  <CompactSlider
                    label="Hue Width"
                    value={sel.hueWidthDeg}
                    min={5}
                    max={90}
                    step={1}
                    format={(v) => `±${Math.round(v)}°`}
                    onChange={(v) => commitCinema({ ...cinema, selectiveColor: { ...sel, hueWidthDeg: v } })}
                  />
                  <CompactSlider
                    label="Color Boost"
                    value={sel.satBoost}
                    min={1}
                    max={2.5}
                    step={0.05}
                    format={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) => commitCinema({ ...cinema, selectiveColor: { ...sel, satBoost: v } })}
                  />
                  <label className="flex items-center gap-1.5 text-[10px] text-white/70 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={sel.protectSkin}
                      onChange={(e) =>
                        commitCinema({ ...cinema, selectiveColor: { ...sel, protectSkin: e.target.checked } })
                      }
                      className="accent-blue-400"
                    />
                    <span>Protect skin tones (keep face/hands monochrome)</span>
                  </label>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 2: PRIMARY & LOG WHEELS, WIDE-GAMUT CST & NODE GRAPH             */}
      {/* ===================================================================== */}
      {tab === "primary" && (
        <div className="flex flex-col gap-2.5">
          {/* CST Input / Output + HDR Tonemap */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-white/[0.03] ring-1 ring-white/10">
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
            <label className="flex items-center gap-1.5 text-[10px] text-white/65 cursor-pointer">
              <input
                type="checkbox"
                checked={graph.tonemapHdrToSdr}
                onChange={(e) => commitGraph({ ...graph, tonemapHdrToSdr: e.target.checked })}
                className="accent-blue-500"
              />
              <span>ACES Filmic HDR → SDR highlight roll-off (3×3 AP1 Wide Gamut)</span>
            </label>
          </div>

          {/* Color Node Pipeline */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-white/[0.03] ring-1 ring-white/10">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10px] uppercase tracking-wider text-white/50 font-semibold">
                Nodes ({graph.nodes.length})
              </span>
              <div className="flex items-center gap-1">
                {(["serial", "parallel", "layer", "outside"] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    title={NODE_KIND_HELP[k]}
                    onClick={() => addNode(k)}
                    className="flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/15 text-[9.5px] capitalize"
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
                      title={node.enabled ? "Bypass node" : "Enable node"}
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

            <CompactSlider
              label="Key Gain"
              value={activeNode.keyOutputGain}
              min={0}
              max={1}
              step={0.02}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => updateActiveNode({ keyOutputGain: v })}
            />
          </div>

          {/* Primary Wheels <-> Log Wheels Toggle */}
          <div className="flex flex-col gap-2 p-2 rounded-lg bg-black/45 ring-1 ring-white/10">
            <div className="flex items-center justify-between">
              <span className="text-[10px] uppercase tracking-wider text-white/50 font-semibold">
                {wheelMode === "primary" ? "Primary Wheels (ACEScct)" : "Log Zoned Wheels"}
              </span>
              <div className="flex items-center gap-0.5 bg-white/5 rounded p-0.5">
                <button
                  type="button"
                  onClick={() => setWheelMode("primary")}
                  className={`px-2 py-0.5 rounded text-[9.5px] ${
                    wheelMode === "primary" ? "bg-blue-500/35 text-white" : "text-white/55"
                  }`}
                >
                  Primary
                </button>
                <button
                  type="button"
                  onClick={() => setWheelMode("log")}
                  className={`px-2 py-0.5 rounded text-[9.5px] ${
                    wheelMode === "log" ? "bg-blue-500/35 text-white" : "text-white/55"
                  }`}
                >
                  Log
                </button>
              </div>
            </div>

            {wheelMode === "primary" ? (
              <div className="grid grid-cols-2 gap-3">
                <ColorWheel
                  label="Lift"
                  hint="Shadows tint & brightness"
                  rgb={activeNode.primary.lift}
                  base={0}
                  chromaScale={0.45}
                  onChange={(lift) => updatePrimary({ lift })}
                />
                <ColorWheel
                  label="Gamma"
                  hint="Midtones tint & brightness"
                  rgb={activeNode.primary.gamma}
                  base={0}
                  chromaScale={0.75}
                  onChange={(gamma) => updatePrimary({ gamma })}
                />
                <ColorWheel
                  label="Gain"
                  hint="Highlights tint & brightness"
                  rgb={activeNode.primary.gain}
                  base={1}
                  chromaScale={0.75}
                  onChange={(gain) => updatePrimary({ gain })}
                />
                <ColorWheel
                  label="Offset"
                  hint="Global tint & brightness"
                  rgb={activeNode.primary.offset}
                  base={0}
                  chromaScale={0.45}
                  onChange={(offset) => updatePrimary({ offset })}
                />
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <div className="grid grid-cols-3 gap-1.5">
                  <ColorWheel
                    label="Shadows"
                    hint="Deep shadow zone below Low Range"
                    rgb={logWheels.shadows}
                    base={0}
                    chromaScale={0.8}
                    onChange={(shadows) => updateLogWheels({ shadows })}
                  />
                  <ColorWheel
                    label="Midtones"
                    hint="Midtone zone between Low & High Range"
                    rgb={logWheels.midtones}
                    base={0}
                    chromaScale={0.8}
                    onChange={(midtones) => updateLogWheels({ midtones })}
                  />
                  <ColorWheel
                    label="Highlights"
                    hint="Highlight zone above High Range"
                    rgb={logWheels.highlights}
                    base={0}
                    chromaScale={0.8}
                    onChange={(highlights) => updateLogWheels({ highlights })}
                  />
                </div>
                <CompactSlider
                  label="Low Range"
                  value={logWheels.lowRange}
                  min={0.08}
                  max={0.55}
                  step={0.01}
                  onChange={(v) => updateLogWheels({ lowRange: v })}
                />
                <CompactSlider
                  label="High Range"
                  value={logWheels.highRange}
                  min={0.45}
                  max={0.95}
                  step={0.01}
                  onChange={(v) => updateLogWheels({ highRange: v })}
                />
              </div>
            )}
          </div>

          {/* Precision Primary Sliders */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-black/35 ring-1 ring-white/10">
            <CompactSlider
              label="Exposure"
              value={activeNode.primary.exposure}
              min={-2}
              max={2}
              step={0.05}
              format={(v) => `${v >= 0 ? "+" : ""}${v.toFixed(2)} EV`}
              onChange={(v) => updatePrimary({ exposure: v })}
            />
            <CompactSlider
              label="Contrast"
              value={activeNode.primary.contrast}
              min={0.2}
              max={2.0}
              step={0.02}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => updatePrimary({ contrast: v })}
            />
            <CompactSlider
              label="Pivot"
              value={activeNode.primary.pivot}
              min={0.1}
              max={0.85}
              step={0.01}
              onChange={(v) => updatePrimary({ pivot: v })}
            />
            <CompactSlider
              label="Saturation"
              value={activeNode.primary.saturation}
              min={0}
              max={2.0}
              step={0.02}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => updatePrimary({ saturation: v })}
            />
            <CompactSlider
              label="Temp"
              value={activeNode.primary.temperature}
              min={-1}
              max={1}
              step={0.02}
              format={(v) => `${Math.round(v * 100)}`}
              onChange={(v) => updatePrimary({ temperature: v })}
            />
            <CompactSlider
              label="Tint"
              value={activeNode.primary.tint}
              min={-1}
              max={1}
              step={0.02}
              format={(v) => `${Math.round(v * 100)}`}
              onChange={(v) => updatePrimary({ tint: v })}
            />
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 3: FILM OPTICS & PRINT STOCK EMULATION (DEHANCER / FILMCONVERT)  */}
      {/* ===================================================================== */}
      {tab === "film" && (
        <div className="flex flex-col gap-2.5">
          {/* Print Film Stock & Color Density */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-black/45 ring-1 ring-white/10">
            <span className="text-[10px] uppercase tracking-wider text-amber-300/90 font-semibold">
              Print Film Stock &amp; Dye Density
            </span>
            <select
              value={cinema.printStock?.stock ?? "none"}
              onChange={(e) =>
                commitCinema({
                  ...cinema,
                  printStock: {
                    stock: e.target.value as PrintFilmStock,
                    intensity: cinema.printStock?.intensity ?? 0.85,
                  },
                })
              }
              className="bg-black/70 text-white/90 text-[11px] rounded px-2 py-1.5 ring-1 ring-white/15"
            >
              {PRINT_FILM_STOCKS.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label} — {s.desc}
                </option>
              ))}
            </select>
            {(cinema.printStock?.stock ?? "none") !== "none" && (
              <CompactSlider
                label="Stock Mix"
                value={cinema.printStock?.intensity ?? 0.85}
                min={0}
                max={1}
                step={0.02}
                format={(v) => `${Math.round(v * 100)}%`}
                onChange={(v) =>
                  commitCinema({
                    ...cinema,
                    printStock: { stock: cinema.printStock?.stock ?? "kodak-2383-d65", intensity: v },
                  })
                }
              />
            )}
            <CompactSlider
              label="Color Density"
              value={cinema.colorDensity ?? 0}
              min={-0.5}
              max={1.0}
              step={0.02}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => commitCinema({ ...cinema, colorDensity: v })}
            />
          </div>

          {/* Halation & Pro-Mist Bloom */}
          <div className="flex flex-col gap-2 p-2 rounded-lg bg-black/45 ring-1 ring-white/10">
            <span className="text-[10px] uppercase tracking-wider text-white/50 font-semibold">
              Optical Halation &amp; Pro-Mist Bloom
            </span>

            {/* Halation */}
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-1.5 text-[10.5px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={optics.halationEnabled}
                    onChange={(e) =>
                      commitCinema({ ...cinema, filmOptics: { ...optics, halationEnabled: e.target.checked } })
                    }
                    className="accent-orange-500"
                  />
                  <span>Halation (35mm Red-Orange Glow)</span>
                </label>
                <input
                  type="color"
                  value={rgb01ToHex(optics.halationColor)}
                  onChange={(e) =>
                    commitCinema({
                      ...cinema,
                      filmOptics: { ...optics, halationEnabled: true, halationColor: hexToRgb01(e.target.value) },
                    })
                  }
                  className="w-7 h-4 rounded bg-transparent cursor-pointer border-0"
                />
              </div>
              {optics.halationEnabled && (
                <>
                  <CompactSlider
                    label="Strength"
                    value={optics.halationStrength}
                    min={0}
                    max={1.5}
                    step={0.04}
                    format={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) => commitCinema({ ...cinema, filmOptics: { ...optics, halationStrength: v } })}
                  />
                  <CompactSlider
                    label="Threshold"
                    value={optics.halationThreshold}
                    min={0.45}
                    max={0.95}
                    step={0.01}
                    onChange={(v) => commitCinema({ ...cinema, filmOptics: { ...optics, halationThreshold: v } })}
                  />
                  <CompactSlider
                    label="Spread"
                    value={optics.halationRadius}
                    min={0.004}
                    max={0.04}
                    step={0.001}
                    format={(v) => `${(v * 100).toFixed(1)}%`}
                    onChange={(v) => commitCinema({ ...cinema, filmOptics: { ...optics, halationRadius: v } })}
                  />
                </>
              )}
            </div>

            {/* Pro-Mist Bloom */}
            <div className="flex flex-col gap-1 pt-1.5 border-t border-white/10">
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-1.5 text-[10.5px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={optics.bloomEnabled}
                    onChange={(e) =>
                      commitCinema({ ...cinema, filmOptics: { ...optics, bloomEnabled: e.target.checked } })
                    }
                    className="accent-pink-400"
                  />
                  <span>Bloom / Pro-Mist Diffusion</span>
                </label>
                <input
                  type="color"
                  value={rgb01ToHex(optics.bloomColor)}
                  onChange={(e) =>
                    commitCinema({
                      ...cinema,
                      filmOptics: { ...optics, bloomEnabled: true, bloomColor: hexToRgb01(e.target.value) },
                    })
                  }
                  className="w-7 h-4 rounded bg-transparent cursor-pointer border-0"
                />
              </div>
              {optics.bloomEnabled && (
                <>
                  <CompactSlider
                    label="Strength"
                    value={optics.bloomStrength}
                    min={0}
                    max={1.2}
                    step={0.04}
                    format={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) => commitCinema({ ...cinema, filmOptics: { ...optics, bloomStrength: v } })}
                  />
                  <CompactSlider
                    label="Threshold"
                    value={optics.bloomThreshold}
                    min={0.25}
                    max={0.9}
                    step={0.01}
                    onChange={(v) => commitCinema({ ...cinema, filmOptics: { ...optics, bloomThreshold: v } })}
                  />
                  <CompactSlider
                    label="Haze Radius"
                    value={optics.bloomRadius}
                    min={0.005}
                    max={0.045}
                    step={0.001}
                    format={(v) => `${(v * 100).toFixed(1)}%`}
                    onChange={(v) => commitCinema({ ...cinema, filmOptics: { ...optics, bloomRadius: v } })}
                  />
                </>
              )}
            </div>
          </div>

          {/* Silver-Halide Film Grain, Gate Weave, Optical Vignette & Split Toning */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-black/45 ring-1 ring-white/10">
            <span className="text-[10px] uppercase tracking-wider text-white/50 font-semibold">
              Film Texture &amp; Split Tone
            </span>
            <CompactSlider
              label="Film Grain"
              value={optics.grainAmount}
              min={0}
              max={0.08}
              step={0.002}
              format={(v) => `${Math.round(v * 1000)}`}
              onChange={(v) => commitCinema({ ...cinema, filmOptics: { ...optics, grainAmount: v } })}
            />
            {optics.grainAmount > 0.0005 && (
              <CompactSlider
                label="Grain Size"
                value={optics.grainSize}
                min={0.5}
                max={2.5}
                step={0.1}
                format={(v) => `${v.toFixed(1)}×`}
                onChange={(v) => commitCinema({ ...cinema, filmOptics: { ...optics, grainSize: v } })}
              />
            )}
            <CompactSlider
              label="Gate Weave"
              value={optics.gateWeavePx}
              min={0}
              max={3}
              step={0.1}
              format={(v) => `${v.toFixed(1)} px`}
              onChange={(v) => commitCinema({ ...cinema, filmOptics: { ...optics, gateWeavePx: v } })}
            />
            <CompactSlider
              label="Vignette"
              value={optics.vignetteAmount}
              min={0}
              max={0.8}
              step={0.02}
              format={(v) => `${Math.round(v * 100)}%`}
              onChange={(v) => commitCinema({ ...cinema, filmOptics: { ...optics, vignetteAmount: v } })}
            />

            {/* Split Tone */}
            <div className="flex flex-col gap-1 pt-1.5 border-t border-white/10">
              <div className="flex items-center justify-between">
                <label className="flex items-center gap-1.5 text-[10.5px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={splitTone.enabled}
                    onChange={(e) =>
                      commitCinema({ ...cinema, splitTone: { ...splitTone, enabled: e.target.checked } })
                    }
                    className="accent-cyan-400"
                  />
                  <span>Split Toning</span>
                </label>
                <div className="flex items-center gap-1">
                  <input
                    type="color"
                    title="Shadow tone"
                    value={rgb01ToHex(splitTone.shadowColor)}
                    onChange={(e) =>
                      commitCinema({
                        ...cinema,
                        splitTone: { ...splitTone, enabled: true, shadowColor: hexToRgb01(e.target.value) },
                      })
                    }
                    className="w-6 h-4 rounded bg-transparent cursor-pointer border-0"
                  />
                  <input
                    type="color"
                    title="Highlight tone"
                    value={rgb01ToHex(splitTone.highlightColor)}
                    onChange={(e) =>
                      commitCinema({
                        ...cinema,
                        splitTone: { ...splitTone, enabled: true, highlightColor: hexToRgb01(e.target.value) },
                      })
                    }
                    className="w-6 h-4 rounded bg-transparent cursor-pointer border-0"
                  />
                </div>
              </div>
              {splitTone.enabled && (
                <>
                  <CompactSlider
                    label="Strength"
                    value={splitTone.strength}
                    min={0}
                    max={1}
                    step={0.02}
                    format={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) => commitCinema({ ...cinema, splitTone: { ...splitTone, strength: v } })}
                  />
                  <CompactSlider
                    label="Balance"
                    value={splitTone.balance}
                    min={-1}
                    max={1}
                    step={0.04}
                    onChange={(v) => commitCinema({ ...cinema, splitTone: { ...splitTone, balance: v } })}
                  />
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 4: RGB / LUMA & 6 HSL CURVES (PER ACTIVE NODE)                   */}
      {/* ===================================================================== */}
      {tab === "curves" && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between text-[10px] text-white/55 px-0.5">
            <span>
              Editing Node: <strong className="text-blue-200">{activeNode.label}</strong>
            </span>
            <span>Baked in 32-bit LUT</span>
          </div>
          <ColorCurvesEditor curves={activeNode.curves ?? {}} onChange={updateCurves} />
        </div>
      )}

      {/* ===================================================================== */}
      {/* TAB 5: HSL QUALIFIER & SPATIAL POWER WINDOWS                         */}
      {/* ===================================================================== */}
      {tab === "qualwin" && (
        <div className="flex flex-col gap-2.5">
          {/* HSL Qualifier */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-black/45 ring-1 ring-white/10">
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-1.5 text-[10.5px] font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={qualifier.enabled}
                  onChange={(e) => updateQualifier({ enabled: e.target.checked })}
                  className="accent-blue-500"
                />
                <span>HSL Qualifier ({activeNode.label})</span>
              </label>
              <button
                type="button"
                onClick={() =>
                  updateColorMonitorState({
                    overlayMode: monitor.overlayMode === "highlight" ? "none" : "highlight",
                    highlightNodeId: activeNode.id,
                  })
                }
                className={`px-1.5 py-0.5 rounded text-[9.5px] ${
                  monitor.overlayMode === "highlight"
                    ? "bg-amber-500/35 text-amber-200 ring-1 ring-amber-400/50"
                    : "bg-white/10 text-white/70 hover:text-white"
                }`}
              >
                Highlight
              </button>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() =>
                  updateQualifier({
                    enabled: true,
                    hueCenterDeg: 20,
                    hueWidthDeg: 18,
                    hueSoftnessDeg: 12,
                    satMin: 0.14,
                    satMax: 0.72,
                    lumMin: 0.16,
                    lumMax: 0.85,
                    invert: false,
                  })
                }
                className="flex-1 py-1 rounded bg-white/10 hover:bg-white/15 text-[10px]"
              >
                Skin Tones
              </button>
              <button
                type="button"
                onClick={handleOneClickSelectivePopNode}
                className="flex-1 py-1 rounded bg-fuchsia-500/20 hover:bg-fuchsia-500/30 text-fuchsia-200 text-[10px]"
              >
                + Outside B&amp;W Pop
              </button>
            </div>

            {qualifier.enabled && (
              <>
                <div className="flex items-center gap-2 text-[10px]">
                  <span className="w-[72px] text-white/60 shrink-0">Hue Center</span>
                  <input
                    type="range"
                    min={0}
                    max={360}
                    step={1}
                    value={qualifier.hueCenterDeg}
                    onChange={(e) => updateQualifier({ hueCenterDeg: parseFloat(e.target.value) })}
                    className="flex-1 h-2 rounded cursor-pointer appearance-none"
                    style={{
                      background:
                        "linear-gradient(90deg, #ff3b30, #ffcc00, #34c759, #32ade6, #007aff, #af52de, #ff3b30)",
                    }}
                  />
                  <span className="w-11 text-right font-mono text-white/75">{Math.round(qualifier.hueCenterDeg)}°</span>
                </div>
                <CompactSlider
                  label="Hue Width"
                  value={qualifier.hueWidthDeg}
                  min={4}
                  max={120}
                  step={1}
                  format={(v) => `±${Math.round(v)}°`}
                  onChange={(v) => updateQualifier({ hueWidthDeg: v })}
                />
                <CompactSlider
                  label="Hue Soft"
                  value={qualifier.hueSoftnessDeg}
                  min={1}
                  max={60}
                  step={1}
                  format={(v) => `${Math.round(v)}°`}
                  onChange={(v) => updateQualifier({ hueSoftnessDeg: v })}
                />
                <CompactSlider
                  label="Sat Min"
                  value={qualifier.satMin}
                  min={0}
                  max={0.95}
                  step={0.02}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => updateQualifier({ satMin: v })}
                />
                <CompactSlider
                  label="Lum Min"
                  value={qualifier.lumMin}
                  min={0}
                  max={0.95}
                  step={0.02}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => updateQualifier({ lumMin: v })}
                />
                <label className="flex items-center gap-1.5 text-[10px] text-white/70 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={qualifier.invert}
                    onChange={(e) => updateQualifier({ invert: e.target.checked })}
                    className="accent-blue-400"
                  />
                  <span>Invert Qualifier Matte</span>
                </label>
              </>
            )}
          </div>

          {/* Spatial Power Window */}
          <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-black/45 ring-1 ring-white/10">
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-1.5 text-[10.5px] font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={pWindow.enabled}
                  onChange={(e) => updateWindow({ enabled: e.target.checked })}
                  className="accent-blue-500"
                />
                <span>Power Window ({activeNode.label})</span>
              </label>
              <button
                type="button"
                onClick={() => addNode("outside")}
                title="Add an Outside node that automatically grades outside this Power Window"
                className="px-1.5 py-0.5 rounded bg-white/10 hover:bg-white/15 text-[9.5px]"
              >
                + Outside
              </button>
            </div>

            {pWindow.enabled && (
              <>
                <div className="grid grid-cols-3 gap-1">
                  {(["ellipse", "rectangle", "linear"] as const).map((shape) => (
                    <button
                      key={shape}
                      type="button"
                      onClick={() => updateWindow({ shape })}
                      className={`py-1 rounded text-[10px] capitalize ${
                        pWindow.shape === shape
                          ? "bg-blue-500/30 text-blue-100 ring-1 ring-blue-400/50"
                          : "bg-white/5 text-white/65"
                      }`}
                    >
                      {shape}
                    </button>
                  ))}
                </div>
                <CompactSlider
                  label="Center X"
                  value={pWindow.cx}
                  min={0}
                  max={1}
                  step={0.01}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => updateWindow({ cx: v })}
                />
                <CompactSlider
                  label="Center Y"
                  value={pWindow.cy}
                  min={0}
                  max={1}
                  step={0.01}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => updateWindow({ cy: v })}
                />
                <CompactSlider
                  label="Radius X"
                  value={pWindow.rx}
                  min={0.05}
                  max={0.9}
                  step={0.01}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => updateWindow({ rx: v })}
                />
                <CompactSlider
                  label="Radius Y"
                  value={pWindow.ry}
                  min={0.05}
                  max={0.9}
                  step={0.01}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => updateWindow({ ry: v })}
                />
                <CompactSlider
                  label="Feather"
                  value={pWindow.feather}
                  min={0.02}
                  max={1}
                  step={0.02}
                  format={(v) => `${Math.round(v * 100)}%`}
                  onChange={(v) => updateWindow({ feather: v })}
                />
                <CompactSlider
                  label="Rotation"
                  value={pWindow.rotationDeg ?? 0}
                  min={-180}
                  max={180}
                  step={1}
                  format={(v) => `${Math.round(v)}°`}
                  onChange={(v) => updateWindow({ rotationDeg: v })}
                />
                <label className="flex items-center gap-1.5 text-[10px] text-white/70 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={pWindow.invert}
                    onChange={(e) => updateWindow({ invert: e.target.checked })}
                    className="accent-blue-400"
                  />
                  <span>Invert Window</span>
                </label>
              </>
            )}
          </div>
        </div>
      )}

      {/* Still Gallery & Auto Shot Match */}
      <div className="flex flex-col gap-1.5 p-2 rounded-lg bg-white/[0.03] ring-1 ring-white/10">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleGrabStill}
            className="flex-1 flex items-center justify-center gap-1 py-1 rounded bg-white/10 hover:bg-white/15 text-[10.5px]"
          >
            <IoCameraOutline size={12} />
            Grab Still
          </button>
          <button
            type="button"
            disabled={stills.length === 0}
            onClick={() => stills[0] && void handleShotMatch(stills[0])}
            className="flex-1 flex items-center justify-center gap-1 py-1 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 text-[10.5px] disabled:opacity-40"
          >
            <IoColorWandOutline size={12} />
            Shot Match
          </button>
        </div>

        {stills.length > 0 && (
          <div className="grid grid-cols-2 gap-1.5 pt-1">
            {stills.map((st) => {
              const wiping = monitor.wipeEnabled && monitor.wipeStillDataUrl === st.thumbDataUrl;
              return (
                <div
                  key={st.id}
                  className={`flex flex-col gap-1 p-1 rounded bg-black/50 ring-1 ${
                    wiping ? "ring-blue-400" : "ring-white/10"
                  }`}
                >
                  <img
                    src={st.thumbDataUrl}
                    alt={st.label}
                    className="w-full h-12 object-cover rounded-sm"
                  />
                  <div className="flex items-center justify-between gap-0.5 text-[9px]">
                    <button
                      type="button"
                      onClick={() =>
                        updateColorMonitorState(
                          wiping
                            ? { wipeEnabled: false, wipeStillDataUrl: null, wipeStillLabel: null }
                            : { wipeEnabled: true, wipeStillDataUrl: st.thumbDataUrl, wipeStillLabel: st.label }
                        )
                      }
                      className={`px-1 py-0.5 rounded ${wiping ? "bg-blue-500 text-white" : "bg-white/10 hover:bg-white/20 text-white/80"}`}
                    >
                      Wipe
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (!targetClip) return;
                        editStore.updateClipEffects(targetClip.id, {
                          grade: st.gradeSnapshot ? JSON.parse(JSON.stringify(st.gradeSnapshot)) : undefined,
                        });
                        setStatus(`Applied full grade from ${st.label}.`);
                      }}
                      className="px-1 py-0.5 rounded bg-white/10 hover:bg-white/20 text-white/80"
                    >
                      Apply
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleShotMatch(st)}
                      className="px-1 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/35 text-amber-200"
                    >
                      Match
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {status && <p className="text-[10px] text-sky-300/90 leading-snug">{status}</p>}

      {/* Live Video Scopes & Monitor Overlays */}
      <VideoScopesPanel />
    </div>
  );
};

export default ProColorPanel;
