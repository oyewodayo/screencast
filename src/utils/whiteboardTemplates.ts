// utils/whiteboardTemplates.ts
//
// World-class starter templates for WhiteboardHome (new document creation) and WhiteboardEditor
// (insert onto current page via Ctrl+K or Templates menu). Built purely from native WhiteboardNode
// & WhiteboardEdge primitives (Artboard frames, elevated cards, icons, charts, equations, sticky
// notes, checklists, and Mind Map topics) so every template is 100% editable AND renders realistic
// full-color miniature previews directly through Briefcast's own canvas engine.

import {
  createDefaultWhiteboardEdge,
  createDefaultWhiteboardNode,
  createEmptyWhiteboardDocument,
  createEmptyWhiteboardPage,
  WHITEBOARD_SCHEMA_VERSION,
  WhiteboardCanvasTheme,
  WhiteboardDocument,
  WhiteboardEdge,
  WhiteboardNode,
} from "./whiteboardTypes";
import type { StickerIcon } from "./stickerIcons";
import { createMindmapWhiteboardDocument } from "../handlers/whiteboardMindmapHandlers";

export type WhiteboardTemplateId =
  | "blank"
  | "mindmap"
  | "roadmap"
  | "slides"
  | "architecture"
  | "flowchart"
  | "kanban"
  | "swot"
  | "journey"
  | "stem"
  | "kpi"
  | "erd"
  | "wireframe";

export type WhiteboardTemplateCategory = "all" | "diagrams" | "mindmaps" | "slides";

export interface WhiteboardTemplateMeta {
  id: WhiteboardTemplateId;
  name: string;
  tagline: string;
  accent: string;
  badge?: string;
  category: Exclude<WhiteboardTemplateCategory, "all">;
  canvasTheme?: WhiteboardCanvasTheme;
}

export const WHITEBOARD_TEMPLATES: WhiteboardTemplateMeta[] = [
  { id: "blank", name: "Blank Whiteboard", tagline: "Infinite canvas for diagrams & sketches", accent: "#3b82f6", category: "diagrams" },
  { id: "mindmap", name: "Mind Map", tagline: "Radial brainstorming with Tab/Enter branching", accent: "#f59e0b", badge: "Mind Map", category: "mindmaps" },
  { id: "roadmap", name: "Learning Roadmap", tagline: "Topics, resources, checklists & Study Mode", accent: "#10b981", badge: "Study", category: "mindmaps" },
  { id: "slides", name: "Executive Pitch Deck", tagline: "3 studio 16:9 slides with KPIs & live charts", accent: "#6366f1", badge: "Present", category: "slides" },
  { id: "architecture", name: "Cloud Architecture", tagline: "Layered edge, services, AI workers & data blueprint", accent: "#0ea5e9", badge: "Blueprint", category: "diagrams" },
  { id: "flowchart", name: "Decision Flowchart", tagline: "Onboarding & checkout flow with branching paths", accent: "#8b5cf6", badge: "Flow", category: "diagrams" },
  { id: "kanban", name: "Kanban Sprint Board", tagline: "4 framed columns, task cards, folder & checklist", accent: "#f59e0b", badge: "Agile", category: "slides" },
  { id: "swot", name: "SWOT 2×2 Matrix", tagline: "Four-quadrant strategic analysis with sticky cards", accent: "#ec4899", badge: "Strategy", category: "slides" },
  { id: "journey", name: "User Journey Map", tagline: "5-stage UX timeline with emotion curve & insights", accent: "#06b6d4", badge: "UX", category: "mindmaps" },
  { id: "stem", name: "STEM & Math Lecture", tagline: "LaTeX equations, live function graph & physics diagram", accent: "#14b8a6", badge: "STEM", category: "mindmaps", canvasTheme: "paper" },
  { id: "kpi", name: "KPI Metrics Dashboard", tagline: "Executive cards with Bar, Line & Pie data charts", accent: "#2563eb", badge: "Analytics", category: "slides" },
  { id: "erd", name: "Database Schema (ERD)", tagline: "Relational entities with PK/FK fields & cardinality", accent: "#0891b2", badge: "Schema", category: "diagrams" },
  { id: "wireframe", name: "App UI Wireframe Flow", tagline: "Connected mobile & web screens with interaction flow", accent: "#7c3aed", badge: "UI / UX", category: "diagrams" },
];

// ---- Shared Designer Primitive Helpers ----------------------------------------------------------

function makeArtboard(
  title: string,
  x: number,
  y: number,
  width: number,
  height: number,
  fillColor = "#ffffff",
  strokeColor = "#cbd5e1"
): WhiteboardNode {
  const base = createDefaultWhiteboardNode(crypto.randomUUID(), "artboard", 0, 0);
  return {
    ...base,
    x,
    y,
    width,
    height,
    text: title,
    fillColor,
    strokeColor,
    strokeWidth: 1.5,
    cornerRadius: 14,
  };
}

function makeCard(
  x: number,
  y: number,
  width: number,
  height: number,
  fillColor = "#ffffff",
  strokeColor = "#e2e8f0",
  cornerRadius = 14,
  shadow = true
): WhiteboardNode {
  const base = createDefaultWhiteboardNode(crypto.randomUUID(), "rectangle", 0, 0);
  return {
    ...base,
    x,
    y,
    width,
    height,
    text: "",
    fillColor,
    strokeColor,
    strokeWidth: 1.5,
    cornerRadius,
    shadowEnabled: shadow,
    shadowColor: "#0f172a",
    shadowBlur: shadow ? 14 : 0,
    shadowOffsetY: shadow ? 4 : 0,
    shadowOpacity: shadow ? 0.08 : 0,
  };
}

function makeText(
  text: string,
  x: number,
  y: number,
  width: number,
  height: number,
  opts?: {
    fontSize?: number;
    fontWeight?: "normal" | "bold";
    fontColor?: string;
    textAlign?: "left" | "center" | "right";
    verticalAlign?: "top" | "middle" | "bottom";
    fontFamily?: string;
  }
): WhiteboardNode {
  return {
    ...createDefaultWhiteboardNode(crypto.randomUUID(), "text", 0, 0),
    x,
    y,
    width,
    height,
    text,
    fontSize: opts?.fontSize ?? 14,
    fontWeight: opts?.fontWeight ?? "normal",
    fontColor: opts?.fontColor ?? "#0f172a",
    textAlign: opts?.textAlign ?? "left",
    verticalAlign: opts?.verticalAlign ?? "middle",
    fontFamily: opts?.fontFamily ?? "'Inter', system-ui, sans-serif",
  };
}

function makePill(
  text: string,
  x: number,
  y: number,
  width: number,
  height: number,
  fillColor: string,
  fontColor: string,
  strokeColor?: string,
  fontSize = 11
): WhiteboardNode {
  return {
    ...createDefaultWhiteboardNode(crypto.randomUUID(), "rectangle", 0, 0),
    x,
    y,
    width,
    height,
    fillColor,
    strokeColor: strokeColor ?? fillColor,
    strokeWidth: strokeColor ? 1.25 : 0,
    cornerRadius: Math.round(height / 2),
    text,
    fontSize,
    fontWeight: "bold",
    fontColor,
  };
}

function makeIconBadge(
  iconName: StickerIcon,
  x: number,
  y: number,
  size: number,
  fillColor: string,
  strokeColor: string,
  cornerRadius = 10
): WhiteboardNode {
  return {
    ...createDefaultWhiteboardNode(crypto.randomUUID(), "icon", 0, 0, { iconName }),
    x,
    y,
    width: size,
    height: size,
    fillColor,
    strokeColor,
    strokeWidth: 2,
    cornerRadius,
  };
}

function makeSticky(
  text: string,
  x: number,
  y: number,
  fillColor = "#fef08a",
  strokeColor = "#eab308",
  width = 196,
  height = 84
): WhiteboardNode {
  const base = createDefaultWhiteboardNode(crypto.randomUUID(), "note", 0, 0);
  return {
    ...base,
    x,
    y,
    width,
    height,
    text,
    fillColor,
    strokeColor,
    strokeWidth: 1.5,
    fontSize: 13,
    fontWeight: "normal",
    fontColor: "#1f2937",
    textAlign: "left",
    verticalAlign: "top",
    shadowEnabled: true,
    shadowColor: "#0f172a",
    shadowBlur: 12,
    shadowOffsetY: 4,
    shadowOpacity: 0.11,
  };
}

function makeBox(
  text: string,
  x: number,
  y: number,
  width: number,
  height: number,
  fillColor: string,
  strokeColor: string,
  shapeType: WhiteboardNode["shapeType"] = "rectangle",
  cornerRadius = 12,
  fontColor = "#0f172a"
): WhiteboardNode {
  const base = createDefaultWhiteboardNode(crypto.randomUUID(), shapeType, 0, 0);
  return {
    ...base,
    x,
    y,
    width,
    height,
    text,
    fillColor,
    strokeColor,
    strokeWidth: 2,
    cornerRadius,
    fontSize: 14,
    fontWeight: "bold",
    fontColor,
    shadowEnabled: true,
    shadowColor: "#0f172a",
    shadowBlur: 10,
    shadowOffsetY: 3,
    shadowOpacity: 0.08,
  };
}

function connectNodes(
  from: WhiteboardNode,
  to: WhiteboardNode,
  label = "",
  routing: WhiteboardEdge["routing"] = "orthogonal",
  strokeColor = "#475569",
  strokeStyle: WhiteboardEdge["strokeStyle"] = "solid"
): WhiteboardEdge {
  return {
    ...createDefaultWhiteboardEdge(
      crypto.randomUUID(),
      { nodeId: from.id, anchor: "auto" },
      { nodeId: to.id, anchor: "auto" }
    ),
    label,
    routing,
    strokeColor,
    strokeWidth: 2,
    strokeStyle,
    endArrowType: "triangle",
  };
}

/**
 * Builds the nodes and edges for any template (shifted by optional `offsetX`/`offsetY`), suitable
 * for both new-document creation and inserting a template onto an existing page.
 */
export function buildTemplatePageContent(
  templateId: WhiteboardTemplateId,
  offsetX = 0,
  offsetY = 0
): { nodes: WhiteboardNode[]; edges: WhiteboardEdge[] } {
  if (templateId === "blank") return { nodes: [], edges: [] };

  if (templateId === "mindmap" || templateId === "roadmap") {
    const tmp = createMindmapWhiteboardDocument(crypto.randomUUID(), "Template", templateId);
    const page = tmp.pages[0];
    return {
      nodes: page.nodes.map((n) => ({ ...n, x: n.x + offsetX, y: n.y + offsetY })),
      edges: page.edges,
    };
  }

  const nodes: WhiteboardNode[] = [];
  const edges: WhiteboardEdge[] = [];

  if (templateId === "slides") {
    // 3-Slide Executive Pitch Deck: Dark Hero Cover + Product Engine & Bar Chart + Growth Line Chart
    const slideW = 920;
    const slideH = 520;
    const gap = 64;

    const s1 = makeArtboard("1 · Hero Cover", 0, 0, slideW, slideH, "#0f172a", "#1e293b");
    const s2 = makeArtboard("2 · Product Engine", slideW + gap, 0, slideW, slideH, "#ffffff", "#cbd5e1");
    const s3 = makeArtboard("3 · Growth & Milestones", (slideW + gap) * 2, 0, slideW, slideH, "#ffffff", "#cbd5e1");
    nodes.push(s1, s2, s3);

    // --- Slide 1: Executive Dark Hero ---
    nodes.push(
      makePill("BRIEFCAST · 2026 PRODUCT KEYNOTE", 68, 58, 256, 30, "#1e3a8a", "#93c5fd", "#2563eb", 11),
      makeIconBadge("rocket", slideW - 122, 48, 54, "#1e293b", "#60a5fa", 14),
      makeText("One Unified Studio for\nVisual Storytelling.", 68, 112, 760, 128, {
        fontSize: 44,
        fontWeight: "bold",
        fontColor: "#ffffff",
        fontFamily: "'Poppins', system-ui, sans-serif",
      }),
      makeText("Record, edit, diagram, and ship cinema-grade explainers — 100% local and GPU accelerated.", 68, 248, 740, 44, {
        fontSize: 17,
        fontColor: "#94a3b8",
      })
    );
    const heroStats = [
      { value: "10×", label: "Faster Production", accent: "#38bdf8", bg: "#172554", border: "#1d4ed8" },
      { value: "60 fps", label: "Native GPU Engine", accent: "#34d399", bg: "#064e3b", border: "#059669" },
      { value: "100%", label: "Offline & Private", accent: "#c084fc", bg: "#3b0764", border: "#7e22ce" },
    ];
    heroStats.forEach((st, i) => {
      const sx = 68 + i * 268;
      nodes.push(
        makeCard(sx, 336, 244, 122, st.bg, st.border, 16, false),
        makeText(st.value, sx + 22, 352, 200, 48, {
          fontSize: 34,
          fontWeight: "bold",
          fontColor: st.accent,
          fontFamily: "'Poppins', system-ui, sans-serif",
        }),
        makeText(st.label, sx + 22, 408, 200, 30, { fontSize: 14, fontWeight: "bold", fontColor: "#e2e8f0" })
      );
    });

    // --- Slide 2: Architecture Pipeline + Live Speed Bar Chart ---
    const bx = slideW + gap;
    nodes.push(
      makePill("02 · ARCHITECTURE", bx + 54, 42, 148, 26, "#eff6ff", "#1d4ed8", "#bfdbfe", 10),
      makeText("End-to-End Creator Workflow", bx + 54, 76, 620, 42, {
        fontSize: 28,
        fontWeight: "bold",
        fontColor: "#0f172a",
        fontFamily: "'Poppins', system-ui, sans-serif",
      })
    );
    const p1 = makeBox("Capture & Screen\n4K HDR + Audio", bx + 54, 152, 230, 108, "#eff6ff", "#2563eb", "rectangle", 14, "#1e3a8a");
    const p2 = makeBox("AI Studio Engine\nCutout · Relight · Motion", bx + 344, 152, 236, 108, "#ecfdf5", "#059669", "rectangle", 14, "#065f46");
    const p3 = makeBox("Instant Delivery\nMP4 · PDF · Social", bx + 640, 152, 226, 108, "#f5f3ff", "#7c3aed", "rectangle", 14, "#4c1d95");
    nodes.push(p1, p2, p3);
    edges.push(
      connectNodes(p1, p2, "Zero-copy", "curved", "#2563eb"),
      connectNodes(p2, p3, "GPU Export", "curved", "#059669")
    );
    nodes.push(
      makeCard(bx + 54, 296, 472, 184, "#f8fafc", "#e2e8f0", 14, false),
      makeText("Render Speed Benchmark (Relative Throughput)", bx + 74, 308, 420, 26, {
        fontSize: 13,
        fontWeight: "bold",
        fontColor: "#334155",
      }),
      {
        ...createDefaultWhiteboardNode(crypto.randomUUID(), "barChart", 0, 0),
        x: bx + 74,
        y: 336,
        width: 432,
        height: 132,
        fillColor: "#2563eb",
        strokeColor: "#1d4ed8",
        chartData: [24, 42, 68, 96],
        showChartLabels: true,
      },
      makeCard(bx + 550, 296, 316, 184, "#0f172a", "#1e293b", 14, false),
      makeText("Key Engineering Edge", bx + 572, 316, 270, 28, { fontSize: 15, fontWeight: "bold", fontColor: "#f8fafc" }),
      makeText("• Native Rust + DirectML / Metal\n• Single-file project portability\n• Zero cloud upload waiting\n• Deterministic frame exports", bx + 572, 352, 276, 114, {
        fontSize: 13,
        fontColor: "#cbd5e1",
        verticalAlign: "top",
      })
    );

    // --- Slide 3: Growth Curve + Strategic Takeaways ---
    const cx = (slideW + gap) * 2;
    nodes.push(
      makePill("03 · TRACTION", cx + 54, 42, 130, 26, "#ecfdf5", "#047857", "#a7f3d0", 10),
      makeText("Creator Adoption & Q4 Roadmap", cx + 54, 76, 660, 42, {
        fontSize: 28,
        fontWeight: "bold",
        fontColor: "#0f172a",
        fontFamily: "'Poppins', system-ui, sans-serif",
      }),
      makeCard(cx + 54, 140, 510, 326, "#f8fafc", "#e2e8f0", 14, false),
      makeText("Weekly Active Creators (Thousands)", cx + 74, 154, 380, 26, { fontSize: 13, fontWeight: "bold", fontColor: "#334155" }),
      {
        ...createDefaultWhiteboardNode(crypto.randomUUID(), "lineChart", 0, 0),
        x: cx + 74,
        y: 188,
        width: 470,
        height: 260,
        fillColor: "#10b981",
        strokeColor: "#059669",
        chartData: [12, 22, 31, 48, 67, 94],
        showChartLabels: true,
      },
      makeSticky("1. Unified Video + Design + Whiteboard cuts tool switching by 70%", cx + 590, 142, "#fef08a", "#eab308", 276, 94),
      makeSticky("2. Live Present Mode + Laser Pointer turns diagrams into keynote decks", cx + 590, 256, "#bbf7d0", "#16a34a", 276, 94),
      makeSticky("3. 1-Click Animate as Video Scene ships promo videos in minutes", cx + 590, 370, "#dbeafe", "#2563eb", 276, 94)
    );
  } else if (templateId === "architecture") {
    // Rich Multi-Layer Cloud System Architecture
    const header = makeCard(0, 0, 1120, 82, "#0f172a", "#1e293b", 16, true);
    nodes.push(
      header,
      makeIconBadge("globe", 22, 19, 44, "#1e3a8a", "#38bdf8", 12),
      makeText("Production Cloud Architecture", 80, 14, 480, 32, {
        fontSize: 21,
        fontWeight: "bold",
        fontColor: "#f8fafc",
        fontFamily: "'Poppins', system-ui, sans-serif",
      }),
      makeText("Multi-region edge routing, stateless microservices, async media workers & replicated data tier", 80, 46, 680, 24, {
        fontSize: 12,
        fontColor: "#94a3b8",
      }),
      makePill("99.99% SLA", 864, 24, 108, 32, "#064e3b", "#6ee7b7", "#059669", 11),
      makePill("us-east · eu-west", 984, 24, 118, 32, "#1e293b", "#93c5fd", "#334155", 11)
    );

    const top = 112;
    const h = 440;
    const fClient = makeArtboard("1 · Edge & Clients", 0, top, 240, h, "#f0f9ff", "#38bdf8");
    const fCore = makeArtboard("2 · API & Core Services", 274, top, 366, h, "#eef2ff", "#818cf8");
    const fWorkers = makeArtboard("3 · AI & Event Bus", 674, top, 206, h, "#faf5ff", "#c084fc");
    const fData = makeArtboard("4 · Storage & Cache", 914, top, 206, h, "#f0fdf4", "#4ade80");
    nodes.push(fClient, fCore, fWorkers, fData);

    const web = makeBox("Web Studio\nReact + WebGL2", 26, top + 56, 188, 76, "#ffffff", "#0284c7", "rectangle", 12, "#0c4a6e");
    const desktop = makeBox("Desktop App\nTauri + Rust", 26, top + 184, 188, 76, "#ffffff", "#0284c7", "rectangle", 12, "#0c4a6e");
    const mobile = makeBox("Mobile Companion\nLAN WebRTC", 26, top + 312, 188, 76, "#ffffff", "#0284c7", "rectangle", 12, "#0c4a6e");

    const cdn = makeBox("Edge WAF / CDN\nTLS + Rate Limit", 300, top + 56, 146, 76, "#dbeafe", "#2563eb", "cloud", 12, "#1e3a8a");
    const gw = makeBox("API Gateway\nGraphQL + REST", 300, top + 184, 146, 82, "#1e3a8a", "#3b82f6", "rectangle", 12, "#ffffff");
    const auth = makeBox("Auth & SSO\nOAuth2 / JWT", 476, top + 56, 138, 76, "#ffffff", "#4f46e5", "rectangle", 12, "#312e81");
    const core = makeBox("Workspace API\nProjects & Sync", 476, top + 184, 138, 82, "#e0e7ff", "#4f46e5", "rectangle", 12, "#312e81");
    const billing = makeBox("Billing Service\nUsage & Plans", 476, top + 316, 138, 74, "#ffffff", "#6366f1", "rectangle", 12, "#312e81");

    const queue = makeBox("Event Stream\nKafka / NATS", 698, top + 110, 158, 76, "#f3e8ff", "#9333ea", "rectangle", 12, "#581c87");
    const gpu = makeBox("Media / AI GPU\nRender Workers", 698, top + 260, 158, 86, "#581c87", "#a855f7", "rectangle", 12, "#ffffff");

    const redis = makeBox("Redis Cluster\nHot Cache", 938, top + 56, 158, 78, "#fef3c7", "#d97706", "cylinder", 10, "#78350f");
    const pg = makeBox("PostgreSQL\nPrimary + Replica", 938, top + 184, 158, 86, "#dcfce7", "#16a34a", "cylinder", 10, "#14532d");
    const s3 = makeBox("Object Store\nS3 / R2 Media", 938, top + 314, 158, 78, "#d1fae5", "#059669", "cylinder", 10, "#064e3b");

    nodes.push(web, desktop, mobile, cdn, gw, auth, core, billing, queue, gpu, redis, pg, s3);
    edges.push(
      connectNodes(web, cdn, "HTTPS", "orthogonal", "#0284c7"),
      connectNodes(desktop, gw, "HTTPS/2", "orthogonal", "#2563eb"),
      connectNodes(mobile, gw, "WSS", "orthogonal", "#0284c7"),
      connectNodes(cdn, gw, "", "orthogonal", "#2563eb"),
      connectNodes(gw, auth, "Verify", "orthogonal", "#4f46e5"),
      connectNodes(gw, core, "gRPC", "orthogonal", "#4f46e5"),
      connectNodes(gw, billing, "", "orthogonal", "#6366f1"),
      connectNodes(core, queue, "Events", "orthogonal", "#9333ea"),
      connectNodes(queue, gpu, "Jobs", "orthogonal", "#9333ea"),
      connectNodes(core, redis, "Read", "orthogonal", "#d97706"),
      connectNodes(core, pg, "SQL", "orthogonal", "#16a34a"),
      connectNodes(gpu, s3, "Assets", "orthogonal", "#059669")
    );
  } else if (templateId === "flowchart") {
    // Rich Swimlane Decision Flowchart
    const header = makeCard(0, 0, 960, 74, "#0f172a", "#1e293b", 16, true);
    nodes.push(
      header,
      makeIconBadge("bolt", 20, 15, 44, "#3b0764", "#c084fc", 12),
      makeText("User Onboarding & Pro Upgrade Flow", 78, 12, 520, 30, {
        fontSize: 20,
        fontWeight: "bold",
        fontColor: "#ffffff",
        fontFamily: "'Poppins', system-ui, sans-serif",
      }),
      makeText("Automated signup validation, trial provisioning, payment verification & fallback handling", 78, 42, 620, 22, {
        fontSize: 12,
        fontColor: "#94a3b8",
      }),
      makePill("Happy Path", 726, 21, 102, 30, "#064e3b", "#6ee7b7", "#059669", 11),
      makePill("Error Guard", 840, 21, 102, 30, "#7f1d1d", "#fca5a5", "#dc2626", 11)
    );

    const laneTop = 104;
    nodes.push(
      makeArtboard("Client & Validation", 0, laneTop, 286, 470, "#f8fafc", "#cbd5e1"),
      makeArtboard("Decision & Billing Core", 314, laneTop, 332, 470, "#f5f3ff", "#c4b5fd"),
      makeArtboard("Provisioning & Recovery", 674, laneTop, 286, 470, "#f0fdf4", "#86efac")
    );

    const start = makeBox("Start Signup", 52, laneTop + 56, 182, 56, "#10b981", "#059669", "rectangle", 28, "#ffffff");
    const form = makeBox("Collect Email &\nWorkspace Name", 43, laneTop + 168, 200, 72, "#ffffff", "#2563eb", "rectangle", 12, "#1e3a8a");
    const verify = makeBox("Verify Magic Link", 43, laneTop + 306, 200, 68, "#dbeafe", "#2563eb", "rectangle", 12, "#1e3a8a");

    const validDec = makeBox("Valid\nAccount?", 392, laneTop + 72, 176, 108, "#fef3c7", "#d97706", "diamond", 0, "#78350f");
    const planDec = makeBox("Pro Plan\nSelected?", 392, laneTop + 266, 176, 108, "#ede9fe", "#7c3aed", "diamond", 0, "#4c1d95");

    const errBox = makeBox("Show Inline Error\n& Prompt Retry", 714, laneTop + 88, 206, 74, "#fee2e2", "#dc2626", "rectangle", 12, "#991b1b");
    const stripe = makeBox("Authorize Card\n(Stripe Checkout)", 714, laneTop + 214, 206, 74, "#dbeafe", "#2563eb", "rectangle", 12, "#1e3a8a");
    const activate = makeBox("Activate Workspace\n& Launch Tour", 714, laneTop + 344, 206, 74, "#dcfce7", "#16a34a", "rectangle", 28, "#14532d");

    nodes.push(start, form, verify, validDec, planDec, errBox, stripe, activate);
    edges.push(
      connectNodes(start, form, "", "orthogonal", "#059669"),
      connectNodes(form, verify, "Submit", "orthogonal", "#2563eb"),
      connectNodes(verify, validDec, "Token", "orthogonal", "#2563eb"),
      connectNodes(validDec, errBox, "No", "orthogonal", "#dc2626"),
      connectNodes(validDec, planDec, "Yes", "orthogonal", "#16a34a"),
      connectNodes(planDec, stripe, "Pro", "orthogonal", "#7c3aed"),
      connectNodes(planDec, activate, "Free", "orthogonal", "#16a34a"),
      connectNodes(stripe, activate, "Paid", "orthogonal", "#16a34a")
    );
  } else if (templateId === "kanban") {
    const colW = 280;
    const colH = 520;
    const gap = 28;
    const boardW = colW * 4 + gap * 3;
    const colTop = 148;

    const banner = makeCard(0, 0, boardW, 100, "#0f172a", "#1e293b", 16, true);
    nodes.push(
      banner,
      makeIconBadge("rocket", 24, 26, 48, "#1e3a8a", "#93c5fd", 12),
      makeText("Sprint 14 · Q4 Product Launch", 86, 18, 520, 36, {
        fontSize: 22,
        fontFamily: "'Poppins', system-ui, sans-serif",
        fontWeight: "bold",
        fontColor: "#f8fafc",
      }),
      makeText("Goal: Ship unified Pro Whiteboard, Slide Importer & 60fps Studio Engine", 86, 54, 600, 28, {
        fontSize: 13,
        fontColor: "#94a3b8",
      }),
      makePill("Velocity: 34 pts", boardW - 432, 30, 132, 38, "#1e293b", "#e2e8f0", "#334155", 12),
      makePill("75% Complete", boardW - 288, 30, 132, 38, "#064e3b", "#6ee7b7", "#059669", 12),
      makePill("Status: On Track", boardW - 144, 30, 132, 38, "#1e3a8a", "#bfdbfe", "#2563eb", 12)
    );

    const columns = [
      { title: "Backlog", badge: "Backlog · 3", bg: "#f8fafc", border: "#cbd5e1", headerBg: "#e2e8f0", headerColor: "#334155" },
      { title: "To Do", badge: "To Do · 3", bg: "#fffbeb", border: "#fcd34d", headerBg: "#fef3c7", headerColor: "#92400e" },
      { title: "In Progress", badge: "In Progress · 2", bg: "#eff6ff", border: "#93c5fd", headerBg: "#dbeafe", headerColor: "#1e40af" },
      { title: "Done", badge: "Done · 3", bg: "#f0fdf4", border: "#86efac", headerBg: "#dcfce7", headerColor: "#166534" },
    ];

    columns.forEach((col, i) => {
      const cx = i * (colW + gap);
      nodes.push(makeArtboard(col.title, cx, colTop, colW, colH, col.bg, col.border));
      nodes.push({
        ...createDefaultWhiteboardNode(crypto.randomUUID(), "rectangle", 0, 0),
        x: cx + 14,
        y: colTop + 14,
        width: colW - 28,
        height: 32,
        fillColor: col.headerBg,
        strokeColor: col.border,
        strokeWidth: 1,
        cornerRadius: 8,
        text: col.badge,
        fontSize: 12,
        fontWeight: "bold",
        fontColor: col.headerColor,
        textAlign: "left",
      });
    });

    const makeTaskCard = (
      colIndex: number,
      yOffset: number,
      tag: string,
      tagBg: string,
      tagColor: string,
      title: string,
      meta: string,
      accentBorder = "#e2e8f0"
    ) => {
      const x = colIndex * (colW + gap) + 14;
      const y = colTop + yOffset;
      const w = colW - 28;
      nodes.push(
        makeCard(x, y, w, 112, "#ffffff", accentBorder, 12, true),
        makePill(tag, x + 12, y + 11, Math.min(130, Math.max(76, tag.length * 7 + 16)), 20, tagBg, tagColor, undefined, 10),
        makeText(title, x + 8, y + 34, w - 16, 44, { fontSize: 13, fontWeight: "bold", fontColor: "#0f172a", verticalAlign: "top" }),
        makeText(meta, x + 8, y + 80, w - 16, 24, { fontSize: 11, fontColor: "#64748b" })
      );
    };

    makeTaskCard(0, 58, "RESEARCH", "#f1f5f9", "#475569", "Benchmark 4K WebGL canvas zoom", "3 pts · @alex");
    makeTaskCard(0, 184, "DESIGN", "#f3e8ff", "#7e22ce", "Dark Studio theme icon polish", "2 pts · @maya");
    nodes.push({
      ...createDefaultWhiteboardNode(crypto.randomUUID(), "folder", 0, 0),
      x: 42,
      y: colTop + 322,
      width: 196,
      height: 144,
      fillColor: "#3b82f6",
      strokeColor: "#1d4ed8",
      strokeWidth: 1.25,
      cornerRadius: 12,
      shadowEnabled: true,
      shadowBlur: 12,
      shadowOffsetY: 4,
      shadowOpacity: 0.16,
      text: "Sprint Assets",
      fontSize: 14,
      fontWeight: "bold",
      fontColor: "#ffffff",
    });

    makeTaskCard(1, 58, "HIGH · CORE", "#fee2e2", "#b91c1c", "Add multi-page PDF deck export", "5 pts · @sam", "#fca5a5");
    makeTaskCard(1, 184, "UX POLISH", "#fef3c7", "#b45309", "Draft interactive user walkthrough", "3 pts · @maya", "#fcd34d");
    nodes.push({
      ...makeSticky("Remember: test dark canvas contrast before Friday demo!", colW + gap + 22, colTop + 320, "#fef08a", "#eab308", colW - 44, 118),
      cornerRadius: 10,
    });

    makeTaskCard(2, 58, "IN FLIGHT", "#dbeafe", "#1d4ed8", "Optimize tapered ink & render loop", "8 pts · @dev", "#93c5fd");
    makeTaskCard(2, 184, "INTEGRATION", "#e0e7ff", "#4338ca", "PowerPoint & Google Slides parser", "5 pts · @alex", "#a5b4fc");
    nodes.push({
      ...createDefaultWhiteboardNode(crypto.randomUUID(), "mindmapChecklist", 0, 0, {
        mindmapItems: [
          { id: crypto.randomUUID(), text: "TypeScript 0 errors", checked: true },
          { id: crypto.randomUUID(), text: "Unit tests passing", checked: true },
          { id: crypto.randomUUID(), text: "Cross-platform QA", checked: false },
          { id: crypto.randomUUID(), text: "Record demo clip", checked: false },
        ],
      }),
      x: (colW + gap) * 2 + 14,
      y: colTop + 314,
      width: colW - 28,
      height: 146,
      text: "Definition of Done",
      fillColor: "#ffffff",
      strokeColor: "#93c5fd",
      cornerRadius: 12,
    });

    makeTaskCard(3, 58, "SHIPPED", "#dcfce7", "#15803d", "Floating Studio tool rail & themes", "5 pts · @maya", "#86efac");
    makeTaskCard(3, 184, "SHIPPED", "#dcfce7", "#15803d", "Realtime LaTeX Maths & Vector Icons", "5 pts · @dev", "#86efac");
    makeTaskCard(3, 310, "SHIPPED", "#dcfce7", "#15803d", "Release notes v0.2.3 published", "2 pts · @sam", "#86efac");
  } else if (templateId === "swot") {
    // Boardroom-Ready 2×2 SWOT Strategic Analysis Matrix
    const qW = 460;
    const qH = 276;
    const gap = 24;
    const totalW = qW * 2 + gap;
    const topY = 98;

    nodes.push(
      makeCard(0, 0, totalW, 74, "#0f172a", "#1e293b", 16, true),
      makeIconBadge("target", 20, 15, 44, "#831843", "#f472b6", 12),
      makeText("Q4 Strategic SWOT Analysis", 78, 12, 460, 30, {
        fontSize: 20,
        fontWeight: "bold",
        fontColor: "#ffffff",
        fontFamily: "'Poppins', system-ui, sans-serif",
      }),
      makeText("Internal capabilities vs. external market positioning · Executive Offsite", 78, 42, 560, 22, {
        fontSize: 12,
        fontColor: "#94a3b8",
      }),
      makePill("Internal & External", totalW - 166, 22, 146, 30, "#1e293b", "#e2e8f0", "#334155", 11)
    );

    const quads: {
      title: string;
      badge: string;
      icon: StickerIcon;
      x: number;
      y: number;
      bg: string;
      border: string;
      headerBg: string;
      headerColor: string;
      stickyBg: string;
      stickyBorder: string;
      notes: string[];
    }[] = [
      {
        title: "Strengths",
        badge: "S · STRENGTHS",
        icon: "trophy",
        x: 0,
        y: topY,
        bg: "#f0fdf4",
        border: "#4ade80",
        headerBg: "#16a34a",
        headerColor: "#ffffff",
        stickyBg: "#dcfce7",
        stickyBorder: "#16a34a",
        notes: [
          "100% local GPU speed — zero upload latency",
          "All-in-one Video, Design, Docs & Whiteboard",
          "Native DirectML / Metal AI matting & relighting",
        ],
      },
      {
        title: "Weaknesses",
        badge: "W · WEAKNESSES",
        icon: "alert",
        x: qW + gap,
        y: topY,
        bg: "#fef2f2",
        border: "#f87171",
        headerBg: "#dc2626",
        headerColor: "#ffffff",
        stickyBg: "#fee2e2",
        stickyBorder: "#dc2626",
        notes: [
          "Brand awareness still early vs. legacy suites",
          "Need real-time multiplayer cloud sync option",
          "Mobile companion editing still expanding",
        ],
      },
      {
        title: "Opportunities",
        badge: "O · OPPORTUNITIES",
        icon: "sparkle",
        x: 0,
        y: topY + qH + gap,
        bg: "#eff6ff",
        border: "#60a5fa",
        headerBg: "#2563eb",
        headerColor: "#ffffff",
        stickyBg: "#dbeafe",
        stickyBorder: "#2563eb",
        notes: [
          "Creator fatigue with $60/mo subscriptions",
          "STEM & university lecture recording demand",
          "1-click Diagram → Animated Promo Video",
        ],
      },
      {
        title: "Threats",
        badge: "T · THREATS",
        icon: "shield",
        x: qW + gap,
        y: topY + qH + gap,
        bg: "#fffbeb",
        border: "#fbbf24",
        headerBg: "#d97706",
        headerColor: "#ffffff",
        stickyBg: "#fef3c7",
        stickyBorder: "#d97706",
        notes: [
          "Bundled OS screen tools adding basic AI",
          "Incumbent SaaS suites locking teams in",
          "Rapid shifts in browser & GPU driver APIs",
        ],
      },
    ];

    for (const q of quads) {
      nodes.push(
        makeArtboard(q.title, q.x, q.y, qW, qH, q.bg, q.border),
        makePill(q.badge, q.x + 18, q.y + 18, 152, 28, q.headerBg, q.headerColor, undefined, 11),
        makeIconBadge(q.icon, q.x + qW - 50, q.y + 14, 34, q.stickyBg, q.headerBg, 9)
      );
      q.notes.forEach((txt, idx) => {
        const col = idx < 2 ? idx : 0;
        const row = idx < 2 ? 0 : 1;
        const w = idx < 2 ? 204 : qW - 36;
        const h = idx < 2 ? 96 : 76;
        nodes.push(makeSticky(txt, q.x + 18 + col * 220, q.y + 62 + row * 112, q.stickyBg, q.stickyBorder, w, h));
      });
    }
  } else if (templateId === "journey") {
    // 5-Stage Customer User Journey Map with Chevron Headers, Actions, Emotion Curve & Opportunities
    const stageW = 216;
    const gap = 16;
    const totalW = stageW * 5 + gap * 4;

    nodes.push(
      makeCard(0, 0, totalW, 74, "#0f172a", "#1e293b", 16, true),
      makeIconBadge("flag", 20, 15, 44, "#164e63", "#22d3ee", 12),
      makeText("Customer User Journey Map", 78, 12, 460, 30, {
        fontSize: 20,
        fontWeight: "bold",
        fontColor: "#ffffff",
        fontFamily: "'Poppins', system-ui, sans-serif",
      }),
      makeText("Persona: Solo Creator / Product Educator · Mapping touchpoints, emotions & growth levers", 78, 42, 680, 22, {
        fontSize: 12,
        fontColor: "#94a3b8",
      }),
      makePill("5 Lifecycle Stages", totalW - 166, 22, 146, 30, "#164e63", "#67e8f9", "#0891b2", 11)
    );

    const stages = [
      {
        title: "1 · Discover",
        color: "#0284c7",
        tint: "#f0f9ff",
        action: "Sees promo clip on X / YouTube & visits site",
        touch: "Launch Video · Landing Page",
        opp: "Show interactive 15s demo above the fold",
        stickyBg: "#e0f2fe",
      },
      {
        title: "2 · Try First",
        color: "#7c3aed",
        tint: "#f5f3ff",
        action: "Downloads desktop app & records first clip",
        touch: "Installer · Quick Start",
        opp: "Zero-signup instant recording in 10 seconds",
        stickyBg: "#ede9fe",
      },
      {
        title: "3 · Polish",
        color: "#2563eb",
        tint: "#eff6ff",
        action: "Applies Auto-Captions, Relight & Cutout",
        touch: "Video & Design Studios",
        opp: "1-click presets make first output look pro",
        stickyBg: "#dbeafe",
      },
      {
        title: "4 · Export",
        color: "#059669",
        tint: "#ecfdf5",
        action: "Exports crisp 60fps MP4 & thumbnail PNG",
        touch: "Deliver Page · Clipboard",
        opp: "Direct social aspect presets & fast remux",
        stickyBg: "#d1fae5",
      },
      {
        title: "5 · Advocate",
        color: "#d97706",
        tint: "#fffbeb",
        action: "Shares result online & invites teammates",
        touch: "Community · Referrals",
        opp: "Shareable template packs & referral perks",
        stickyBg: "#fef3c7",
      },
    ];

    stages.forEach((st, i) => {
      const sx = i * (stageW + gap);
      // Chevron step header
      nodes.push(
        makeBox(st.title, sx, 98, stageW, 48, st.color, st.color, "step", 8, "#ffffff"),
        makeCard(sx, 160, stageW, 134, st.tint, st.color, 12, false),
        makeText("USER ACTION", sx + 12, 168, stageW - 24, 18, { fontSize: 10, fontWeight: "bold", fontColor: st.color }),
        makeText(st.action, sx + 12, 188, stageW - 24, 58, { fontSize: 12, fontColor: "#1e293b", verticalAlign: "top" }),
        makePill(st.touch, sx + 12, 254, stageW - 24, 26, "#ffffff", st.color, st.color, 10),
        makeSticky(st.opp, sx, 488, st.stickyBg, st.color, stageW, 88)
      );
    });

    // Full-width Emotion Curve card across the middle
    nodes.push(
      makeCard(0, 312, totalW, 158, "#ffffff", "#cbd5e1", 14, true),
      makeText("EMOTIONAL EXPERIENCE CURVE  (Frustration → Delight)", 18, 322, 420, 22, {
        fontSize: 11,
        fontWeight: "bold",
        fontColor: "#475569",
      }),
      {
        ...createDefaultWhiteboardNode(crypto.randomUUID(), "lineChart", 0, 0),
        x: 24,
        y: 348,
        width: totalW - 48,
        height: 112,
        fillColor: "#06b6d4",
        strokeColor: "#0891b2",
        chartData: [58, 46, 78, 92, 96],
        showChartLabels: true,
      }
    );
  } else if (templateId === "stem") {
    // STEM & Calculus Lecture Board (Paper Theme + LaTeX Equations + Live Function Plot + Physics Diagram)
    const totalW = 1060;
    nodes.push(
      makeCard(0, 0, totalW, 78, "#134e4a", "#0f766e", 16, true),
      makeIconBadge("cap", 20, 17, 44, "#0f766e", "#5eead4", 12),
      makeText("Physics 201 · Damped Harmonic Motion", 78, 13, 560, 32, {
        fontSize: 21,
        fontWeight: "bold",
        fontColor: "#f0fdfa",
        fontFamily: "'Poppins', system-ui, sans-serif",
      }),
      makeText("Interactive lecture canvas with live LaTeX equations, graphing calculator & free-body diagram", 78, 45, 680, 22, {
        fontSize: 12,
        fontColor: "#99f6e4",
      }),
      makePill("LaTeX · Live Graph", totalW - 168, 23, 148, 30, "#0f766e", "#ccfbf1", "#2dd4bf", 11)
    );

    // Left column: Governing Equations card
    nodes.push(
      makeArtboard("1 · Governing Equations", 0, 102, 470, 256, "#ffffff", "#99f6e4"),
      makePill("DIFFERENTIAL FORM", 18, 120, 146, 24, "#ccfbf1", "#0f766e", undefined, 10),
      {
        ...createDefaultWhiteboardNode(crypto.randomUUID(), "equation", 0, 0),
        x: 22,
        y: 152,
        width: 424,
        height: 58,
        text: "m\\frac{d^2x}{dt^2} + c\\frac{dx}{dt} + kx = 0",
        fontSize: 20,
        fontColor: "#0f172a",
      },
      makePill("UNDERDAMPED SOLUTION", 18, 224, 170, 24, "#e0f2fe", "#0369a1", undefined, 10),
      {
        ...createDefaultWhiteboardNode(crypto.randomUUID(), "equation", 0, 0),
        x: 22,
        y: 256,
        width: 424,
        height: 58,
        text: "x(t) = A e^{-\\gamma t}\\cos(\\omega t + \\phi)",
        fontSize: 20,
        fontColor: "#0f172a",
      },
      makeText("Natural frequency:  ω₀ = √(k / m)   ·   Damping ratio:  ζ = c / (2√mk)", 22, 324, 430, 24, {
        fontSize: 12,
        fontColor: "#475569",
      })
    );

    // Bottom Left: Spring-Mass Free-Body Diagram
    nodes.push(
      makeArtboard("2 · Spring-Mass System", 0, 382, 470, 210, "#ffffff", "#cbd5e1"),
      makeCard(24, 424, 24, 134, "#334155", "#0f172a", 4, false),
      {
        ...createDefaultWhiteboardNode(crypto.randomUUID(), "spring", 0, 0),
        x: 52,
        y: 462,
        width: 150,
        height: 58,
        strokeColor: "#0d9488",
        strokeWidth: 3,
      },
      makeBox("Mass m", 206, 444, 108, 92, "#dbeafe", "#2563eb", "rectangle", 12, "#1e3a8a"),
      {
        ...createDefaultWhiteboardNode(crypto.randomUUID(), "vector", 0, 0),
        x: 326,
        y: 472,
        width: 120,
        height: 36,
        text: "F = -kx",
        strokeColor: "#dc2626",
        strokeWidth: 3,
        fontColor: "#dc2626",
        fontWeight: "bold",
      }
    );

    // Right column: Live Graphing Calculator Plot + Key Exam Notes
    nodes.push(
      makeArtboard("3 · Displacement Curve x(t)", 496, 102, 564, 344, "#ffffff", "#38bdf8"),
      {
        ...createDefaultWhiteboardNode(crypto.randomUUID(), "graph", 0, 0, {
          graphExpression: "sin(2*x) * exp(-0.18*x)",
          graphXMin: 0,
          graphXMax: 12,
          graphYMin: -1.1,
          graphYMax: 1.1,
          graphShowGrid: true,
        }),
        x: 514,
        y: 124,
        width: 528,
        height: 304,
        strokeColor: "#0284c7",
        strokeWidth: 3,
      },
      makeSticky("Underdamped (ζ < 1): oscillates with exponential decay envelope ±A·e^(-γt)", 496, 468, "#fef08a", "#eab308", 272, 124),
      makeSticky("Critically Damped (ζ = 1): fastest return to equilibrium with zero overshoot", 788, 468, "#ccfbf1", "#0d9488", 272, 124)
    );
  } else if (templateId === "kpi") {
    // Executive KPI & Analytics Dashboard with Live Bar, Line & Pie Charts
    const totalW = 1080;
    nodes.push(
      makeCard(0, 0, totalW, 76, "#0f172a", "#1e293b", 16, true),
      makeIconBadge("chart", 20, 16, 44, "#1e3a8a", "#60a5fa", 12),
      makeText("Q4 Executive Metrics & Revenue Review", 78, 13, 540, 32, {
        fontSize: 21,
        fontWeight: "bold",
        fontColor: "#ffffff",
        fontFamily: "'Poppins', system-ui, sans-serif",
      }),
      makeText("Live ARR trajectory, acquisition channel mix, and regional expansion targets", 78, 44, 620, 22, {
        fontSize: 12,
        fontColor: "#94a3b8",
      }),
      makePill("FY 2026 · Q4", totalW - 142, 23, 122, 30, "#1e3a8a", "#bfdbfe", "#3b82f6", 11)
    );

    const kpis = [
      { label: "Annual Recurring Rev", val: "$1.42M", delta: "+38% QoQ", accent: "#2563eb", deltaBg: "#dbeafe", deltaText: "#1d4ed8" },
      { label: "Active Teams", val: "14,820", delta: "+24% MoM", accent: "#059669", deltaBg: "#dcfce7", deltaText: "#15803d" },
      { label: "Net Retention", val: "126%", delta: "+6 pts", accent: "#7c3aed", deltaBg: "#ede9fe", deltaText: "#6d28d9" },
      { label: "Customer NPS", val: "74", delta: "Top 5%", accent: "#d97706", deltaBg: "#fef3c7", deltaText: "#b45309" },
    ];
    kpis.forEach((k, i) => {
      const kx = i * 276;
      nodes.push(
        makeCard(kx, 98, 252, 118, "#ffffff", "#e2e8f0", 14, true),
        makeText(k.label, kx + 18, 110, 216, 22, { fontSize: 12, fontWeight: "bold", fontColor: "#64748b" }),
        makeText(k.val, kx + 18, 134, 150, 42, {
          fontSize: 30,
          fontWeight: "bold",
          fontColor: k.accent,
          fontFamily: "'Poppins', system-ui, sans-serif",
        }),
        makePill(k.delta, kx + 18, 180, 92, 24, k.deltaBg, k.deltaText, undefined, 10)
      );
    });

    // Bottom 3 Data Chart Cards (Bar + Line + Pie)
    nodes.push(
      makeCard(0, 240, 356, 316, "#ffffff", "#cbd5e1", 14, true),
      makeText("Quarterly Revenue ($K)", 20, 254, 280, 26, { fontSize: 14, fontWeight: "bold", fontColor: "#0f172a" }),
      {
        ...createDefaultWhiteboardNode(crypto.randomUUID(), "barChart", 0, 0),
        x: 18,
        y: 288,
        width: 320,
        height: 248,
        fillColor: "#2563eb",
        strokeColor: "#1d4ed8",
        chartData: [180, 265, 340, 460],
        showChartLabels: true,
      },

      makeCard(380, 240, 356, 316, "#ffffff", "#cbd5e1", 14, true),
      makeText("Retention Trend (%)", 400, 254, 280, 26, { fontSize: 14, fontWeight: "bold", fontColor: "#0f172a" }),
      {
        ...createDefaultWhiteboardNode(crypto.randomUUID(), "lineChart", 0, 0),
        x: 398,
        y: 288,
        width: 320,
        height: 248,
        fillColor: "#10b981",
        strokeColor: "#059669",
        chartData: [72, 78, 84, 88, 93, 96],
        showChartLabels: true,
      },

      makeCard(760, 240, 320, 316, "#ffffff", "#cbd5e1", 14, true),
      makeText("Revenue Mix by Plan", 780, 254, 280, 26, { fontSize: 14, fontWeight: "bold", fontColor: "#0f172a" }),
      {
        ...createDefaultWhiteboardNode(crypto.randomUUID(), "pieChart", 0, 0),
        x: 786,
        y: 292,
        width: 268,
        height: 242,
        fillColor: "#7c3aed",
        strokeColor: "#4f46e5",
        chartData: [45, 30, 15, 10],
        showChartLabels: true,
      }
    );
  } else if (templateId === "erd") {
    // Clean Relational Database Schema (ERD)
    const totalW = 1040;
    nodes.push(
      makeCard(0, 0, totalW, 74, "#0f172a", "#1e293b", 16, true),
      makeIconBadge("code", 20, 15, 44, "#164e63", "#22d3ee", 12),
      makeText("Core SaaS Database Schema (ERD)", 78, 12, 500, 30, {
        fontSize: 20,
        fontWeight: "bold",
        fontColor: "#ffffff",
        fontFamily: "'Poppins', system-ui, sans-serif",
      }),
      makeText("Normalized PostgreSQL entities, primary/foreign keys & cardinality relationships", 78, 42, 600, 22, {
        fontSize: 12,
        fontColor: "#94a3b8",
      }),
      makePill("PostgreSQL 16", totalW - 144, 22, 124, 30, "#164e63", "#67e8f9", "#0891b2", 11)
    );

    const makeEntity = (
      name: string,
      x: number,
      y: number,
      headerBg: string,
      border: string,
      fields: string[]
    ): WhiteboardNode => {
      const w = 266;
      const h = 54 + fields.length * 30 + 16;
      const container = makeCard(x, y, w, h, "#ffffff", border, 14, true);
      nodes.push(
        container,
        {
          ...createDefaultWhiteboardNode(crypto.randomUUID(), "rectangle", 0, 0),
          x,
          y,
          width: w,
          height: 44,
          fillColor: headerBg,
          strokeColor: border,
          strokeWidth: 1.5,
          cornerRadius: 12,
          text: name,
          fontSize: 14,
          fontWeight: "bold",
          fontColor: "#ffffff",
          fontFamily: "'JetBrains Mono', monospace",
        }
      );
      fields.forEach((f, idx) => {
        nodes.push(
          makeText(f, x + 16, y + 54 + idx * 30, w - 32, 26, {
            fontSize: 12,
            fontColor: idx === 0 ? "#0f172a" : "#334155",
            fontWeight: idx === 0 ? "bold" : "normal",
            fontFamily: "'JetBrains Mono', monospace",
          })
        );
      });
      return container;
    };

    const users = makeEntity("users", 0, 114, "#0284c7", "#38bdf8", [
      "PK  id : uuid",
      "    email : text UNIQUE",
      "    full_name : text",
      "    avatar_url : text",
      "    created_at : timestamptz",
    ]);
    const workspaces = makeEntity("workspaces", 386, 114, "#4f46e5", "#818cf8", [
      "PK  id : uuid",
      "FK  owner_id : uuid",
      "    slug : text UNIQUE",
      "    plan_tier : enum",
      "    created_at : timestamptz",
    ]);
    const projects = makeEntity("projects", 772, 114, "#059669", "#34d399", [
      "PK  id : uuid",
      "FK  workspace_id : uuid",
      "    title : text",
      "    kind : video | board",
      "    updated_at : timestamptz",
    ]);
    const memberships = makeEntity("memberships", 192, 386, "#7c3aed", "#a78bfa", [
      "PK  id : uuid",
      "FK  user_id : uuid",
      "FK  workspace_id : uuid",
      "    role : owner | editor",
    ]);
    const assets = makeEntity("media_assets", 580, 386, "#d97706", "#fbbf24", [
      "PK  id : uuid",
      "FK  project_id : uuid",
      "    storage_key : text",
      "    bytes : bigint",
    ]);

    edges.push(
      connectNodes(users, workspaces, "1 : N", "orthogonal", "#0284c7"),
      connectNodes(workspaces, projects, "1 : N", "orthogonal", "#4f46e5"),
      connectNodes(users, memberships, "1 : N", "orthogonal", "#7c3aed"),
      connectNodes(workspaces, memberships, "1 : N", "orthogonal", "#7c3aed"),
      connectNodes(projects, assets, "1 : N", "orthogonal", "#d97706")
    );
  } else if (templateId === "wireframe") {
    // Connected Mobile + Desktop Product UI Wireframe Flow
    const totalW = 1080;
    nodes.push(
      makeCard(0, 0, totalW, 74, "#0f172a", "#1e293b", 16, true),
      makeIconBadge("laptop", 20, 15, 44, "#3b0764", "#c084fc", 12),
      makeText("Product UI Wireframe & Interaction Flow", 78, 12, 540, 30, {
        fontSize: 20,
        fontWeight: "bold",
        fontColor: "#ffffff",
        fontFamily: "'Poppins', system-ui, sans-serif",
      }),
      makeText("End-to-end screen architecture from onboarding to live studio editor", 78, 42, 560, 22, {
        fontSize: 12,
        fontColor: "#94a3b8",
      }),
      makePill("3 Connected Screens", totalW - 172, 22, 152, 30, "#3b0764", "#e9d5ff", "#9333ea", 11)
    );

    // Screen 1: Mobile Welcome Screen
    const scr1 = makeArtboard("1 · Welcome (Mobile)", 0, 108, 250, 448, "#ffffff", "#94a3b8");
    nodes.push(
      scr1,
      makeCard(16, 128, 218, 134, "#0f172a", "#1e293b", 14, false),
      makeIconBadge("sparkle", 103, 152, 44, "#1e3a8a", "#60a5fa", 12),
      makeText("Briefcast Mobile", 32, 206, 186, 28, { fontSize: 15, fontWeight: "bold", fontColor: "#ffffff", textAlign: "center" }),
      makeText("Capture & send straight\nto your desktop studio", 24, 284, 202, 48, { fontSize: 13, fontColor: "#475569", textAlign: "center" }),
      makePill("Scan Desktop QR", 28, 356, 194, 40, "#2563eb", "#ffffff", undefined, 13),
      makePill("Continue as Guest", 28, 408, 194, 36, "#f1f5f9", "#334155", "#cbd5e1", 12),
      makeSticky("Tap CTA opens live camera pairing", 18, 466, "#fef08a", "#eab308", 214, 72)
    );

    // Screen 2: Project Dashboard (Desktop)
    const scr2 = makeArtboard("2 · Studio Home", 316, 108, 354, 448, "#f8fafc", "#60a5fa");
    nodes.push(
      scr2,
      makeCard(332, 126, 322, 44, "#ffffff", "#e2e8f0", 10, false),
      makeText("Briefcast Studio", 346, 134, 150, 28, { fontSize: 13, fontWeight: "bold", fontColor: "#0f172a" }),
      makePill("+ New Project", 542, 134, 100, 28, "#2563eb", "#ffffff", undefined, 10),
      makeCard(332, 184, 154, 118, "#dbeafe", "#3b82f6", 12, false),
      makeText("Video Editor", 344, 266, 130, 24, { fontSize: 12, fontWeight: "bold", fontColor: "#1e3a8a" }),
      makeCard(500, 184, 154, 118, "#ede9fe", "#7c3aed", 12, false),
      makeText("Design Studio", 512, 266, 130, 24, { fontSize: 12, fontWeight: "bold", fontColor: "#4c1d95" }),
      makeCard(332, 316, 322, 112, "#ffffff", "#e2e8f0", 12, false),
      makeText("Recent Projects", 346, 326, 160, 22, { fontSize: 12, fontWeight: "bold", fontColor: "#334155" }),
      makePill("Launch Promo v2", 346, 356, 138, 28, "#f1f5f9", "#334155", "#cbd5e1", 10),
      makePill("Q4 Architecture", 496, 356, 138, 28, "#f1f5f9", "#334155", "#cbd5e1", 10),
      makePill("Podcast Episode 12", 346, 392, 138, 28, "#f1f5f9", "#334155", "#cbd5e1", 10),
      makePill("Product Pitch Deck", 496, 392, 138, 28, "#f1f5f9", "#334155", "#cbd5e1", 10),
      makeSticky("Hero cards open directly into full-screen workspace", 332, 444, "#dbeafe", "#2563eb", 322, 92)
    );

    // Screen 3: Active Canvas Editor (Desktop)
    const scr3 = makeArtboard("3 · Live Editor", 736, 108, 344, 448, "#ffffff", "#a855f7");
    nodes.push(
      scr3,
      makeCard(752, 126, 312, 40, "#0f172a", "#1e293b", 10, false),
      makeText("Design · Hero Banner", 766, 132, 170, 28, { fontSize: 12, fontWeight: "bold", fontColor: "#ffffff" }),
      makePill("Export 2×", 974, 133, 80, 26, "#2563eb", "#ffffff", undefined, 10),
      makeCard(752, 178, 212, 238, "#f1f5f9", "#cbd5e1", 10, false),
      makeCard(774, 212, 168, 162, "#ffffff", "#2563eb", 10, true),
      makeText("Artboard Preview", 784, 280, 148, 28, { fontSize: 12, fontWeight: "bold", fontColor: "#1e3a8a", textAlign: "center" }),
      makeCard(974, 178, 90, 238, "#f8fafc", "#e2e8f0", 10, false),
      makePill("Relight", 982, 192, 74, 26, "#2563eb", "#ffffff", undefined, 10),
      makePill("Cutout", 982, 226, 74, 26, "#e2e8f0", "#334155", undefined, 10),
      makePill("Refine", 982, 260, 74, 26, "#dcfce7", "#15803d", undefined, 10),
      makeSticky("Real-time GPU preview + 1-click export", 752, 434, "#dcfce7", "#16a34a", 312, 102)
    );

    edges.push(
      connectNodes(scr1, scr2, "Pairs via LAN", "curved", "#2563eb"),
      connectNodes(scr2, scr3, "Open Project", "curved", "#7c3aed")
    );
  }

  return {
    nodes: nodes.map((n) => ({ ...n, x: n.x + offsetX, y: n.y + offsetY })),
    edges,
  };
}

export function createWhiteboardFromTemplate(
  id: string,
  name: string,
  templateId: WhiteboardTemplateId
): WhiteboardDocument {
  if (templateId === "blank") return createEmptyWhiteboardDocument(id, name);
  if (templateId === "mindmap" || templateId === "roadmap") {
    return createMindmapWhiteboardDocument(id, name, templateId);
  }
  const now = new Date().toISOString();
  const meta = WHITEBOARD_TEMPLATES.find((t) => t.id === templateId);
  const page = createEmptyWhiteboardPage(crypto.randomUUID(), meta?.name ?? "Page 1");
  const built = buildTemplatePageContent(templateId, 120, 100);
  page.nodes = built.nodes;
  page.edges = built.edges;
  return {
    version: WHITEBOARD_SCHEMA_VERSION,
    id,
    name,
    showGrid: true,
    snapToGrid: true,
    canvasTheme: meta?.canvasTheme,
    pages: [page],
    activePageId: page.id,
    createdAt: now,
    updatedAt: now,
  };
}
