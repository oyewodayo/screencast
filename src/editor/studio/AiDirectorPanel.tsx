// src/editor/studio/AiDirectorPanel.tsx
//
// Phase B — In-App AI Director & Local MCP Agent Server Panel.
// Mounted inside StudioRightInspector's "AI & Bus" tab.
//   1. Natural-language edit planner (Offline Local Smart Planner + BYOK Gemini/Claude/OpenAI/Ollama)
//   2. Step-by-step Plan Review card with per-step checkboxes & atomic auto-snapshot Undo safety
//   3. Opt-in Local Loopback MCP Server (Start/Stop + Copy MCP Config for Antigravity/Claude/Cursor)
//   4. Collapsible Live EditorCommandBus Audit Stream & Project Snapshot JSON inspector

import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  IoCheckmarkCircleOutline,
  IoChevronDown,
  IoChevronForward,
  IoCloseOutline,
  IoCopyOutline,
  IoEyeOffOutline,
  IoPlayOutline,
  IoRefreshOutline,
  IoScanOutline,
  IoSettingsOutline,
  IoShieldCheckmarkOutline,
  IoSparklesOutline,
  IoStopOutline,
  IoTerminalOutline,
  IoTrashOutline,
} from "react-icons/io5";
import { useEditor } from "../EditorContext";
import type { RedactProgressEvent } from "../../utils/objectFind";
import type { CommandAuditEntry } from "../editorCommands";
import {
  DEFAULT_BASE_URLS_BY_PROVIDER,
  DEFAULT_MODELS_BY_PROVIDER,
  FALLBACK_MODELS_BY_PROVIDER,
  loadAiDirectorSettings,
  saveAiDirectorSettings,
  type AiDirectorPlan,
  type AiDirectorSettings,
  type AiProviderKind,
  type EditorMcpStatus,
  type ProviderModelOption,
} from "../ai/aiDirectorTypes";
import {
  fetchProviderModels,
  fetchPublicModelsCatalog,
  generateAiDirectorPlan,
} from "../ai/aiProviderClient";

const QUICK_PROMPTS = [
  "Blur all emails and phone numbers",
  "Apply film look to all clips and add crossfade transitions",
  'Add title "Product Walkthrough" at 0s',
  "Speed up all clips to 1.25x",
  "Open studio polish",
];

const PROVIDER_LABELS: Record<AiProviderKind, string> = {
  local: "Offline Smart (Free)",
  gemini: "Google Gemini (BYOK)",
  anthropic: "Anthropic Claude (BYOK)",
  openai: "OpenAI (BYOK)",
  deepseek: "DeepSeek (BYOK)",
  ollama: "Local Ollama",
};

const FINDING_KIND_META: Record<string, { label: string; plural: string; badgeClass: string }> = {
  email: {
    label: "Email",
    plural: "Emails",
    badgeClass: "bg-sky-500/20 text-sky-200 border-sky-400/40",
  },
  phone: {
    label: "Phone",
    plural: "Phones",
    badgeClass: "bg-amber-500/20 text-amber-200 border-amber-400/40",
  },
  secret: {
    label: "Secret",
    plural: "Secrets",
    badgeClass: "bg-rose-500/20 text-rose-200 border-rose-400/40",
  },
  card: {
    label: "Card / IP",
    plural: "Cards / IPs",
    badgeClass: "bg-purple-500/20 text-purple-200 border-purple-400/40",
  },
  custom: {
    label: "Match",
    plural: "Matches",
    badgeClass: "bg-teal-500/20 text-teal-200 border-teal-400/40",
  },
};

function fmtTime(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const r = Math.floor(s % 60);
  return `${m}:${r.toString().padStart(2, "0")}`;
}

export const AiDirectorPanel: React.FC = () => {
  const editor = useEditor();
  const { commandBus, getSnapshot } = editor;

  const [settings, setSettings] = useState<AiDirectorSettings>(() => loadAiDirectorSettings());
  const [showSettings, setShowSettings] = useState(false);

  // Live provider model discovery state
  const [modelOptions, setModelOptions] = useState<ProviderModelOption[]>(
    () => FALLBACK_MODELS_BY_PROVIDER[loadAiDirectorSettings().provider]
  );
  const [modelsSource, setModelsSource] = useState<"live" | "catalog" | "fallback">("fallback");
  const [loadingModels, setLoadingModels] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [customModelMode, setCustomModelMode] = useState(false);
  const modelCacheRef = useRef<
    Map<string, { models: ProviderModelOption[]; source: "live" | "catalog" }>
  >(new Map());

  const [prompt, setPrompt] = useState("");
  const promptRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const onFocusAi = () => {
      window.setTimeout(() => promptRef.current?.focus(), 40);
    };
    window.addEventListener("briefcast:focus-ai-director", onFocusAi);
    return () => window.removeEventListener("briefcast:focus-ai-director", onFocusAi);
  }, []);
  const [planning, setPlanning] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [plan, setPlan] = useState<AiDirectorPlan | null>(null);
  const [statusNote, setStatusNote] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [redactProgress, setRedactProgress] = useState<RedactProgressEvent | null>(null);

  useEffect(() => {
    const onRedactProgress = (ev: Event) => {
      const detail = (ev as CustomEvent<RedactProgressEvent>).detail;
      if (!detail) return;
      if (detail.phase === "cancelled") {
        setRedactProgress(null);
      } else {
        setRedactProgress(detail);
      }
    };
    window.addEventListener("briefcast:redact-progress", onRedactProgress);
    return () => window.removeEventListener("briefcast:redact-progress", onRedactProgress);
  }, []);

  // Local MCP Server state
  const [mcpStatus, setMcpStatus] = useState<EditorMcpStatus>({
    running: false,
    url: null,
    mcpEndpoint: null,
    port: null,
    token: null,
  });
  const [mcpBusy, setMcpBusy] = useState(false);
  const [copiedConfig, setCopiedConfig] = useState(false);

  // Developer / Audit drawers
  const [auditEntries, setAuditEntries] = useState<readonly CommandAuditEntry[]>(() =>
    commandBus.getAuditLog()
  );
  const [showAudit, setShowAudit] = useState(false);
  const [showSnapshotJson, setShowSnapshotJson] = useState(false);
  const auditSectionRef = useRef<HTMLDivElement>(null);
  const snapshotSectionRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (showAudit) {
      window.setTimeout(() => {
        auditSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }, 30);
    }
  }, [showAudit]);

  useEffect(() => {
    if (showSnapshotJson) {
      window.setTimeout(() => {
        snapshotSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }, 30);
    }
  }, [showSnapshotJson]);

  useEffect(() => {
    setAuditEntries([...commandBus.getAuditLog()]);
    return commandBus.subscribe(() => {
      setAuditEntries([...commandBus.getAuditLog()]);
    });
  }, [commandBus]);

  useEffect(() => {
    // Pre-warm the live public model catalog (6h cache) so newest releases appear immediately.
    void fetchPublicModelsCatalog();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;
    void invoke<EditorMcpStatus>("editor_mcp_status")
      .then(setMcpStatus)
      .catch(() => {});
  }, []);

  const updateSettings = (patch: Partial<AiDirectorSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveAiDirectorSettings(next);
      return next;
    });
  };

  const refreshProviderModels = async (
    target: Pick<AiDirectorSettings, "provider" | "apiKey" | "baseUrl" | "model">,
    options?: { force?: boolean; autoSelectLatest?: boolean }
  ) => {
    const provider = target.provider;
    if (provider === "local") {
      setModelOptions(FALLBACK_MODELS_BY_PROVIDER.local);
      setModelsSource("live");
      setModelsError(null);
      return;
    }

    const cacheKey = `${provider}|${target.baseUrl.trim()}|${target.apiKey.trim().slice(-8)}`;
    const cached = !options?.force ? modelCacheRef.current.get(cacheKey) : undefined;
    if (cached && cached.models.length > 0) {
      setModelOptions(cached.models);
      setModelsSource(cached.source);
      setModelsError(null);
      const isStaleDefault = target.model === DEFAULT_MODELS_BY_PROVIDER[provider];
      if (
        options?.autoSelectLatest &&
        (isStaleDefault || !cached.models.some((m) => m.id === target.model))
      ) {
        updateSettings({ model: cached.models[0].id });
      }
      return;
    }

    setLoadingModels(true);
    setModelsError(null);
    try {
      const res = await fetchProviderModels(target, { force: options?.force });
      setModelOptions(res.models);
      setModelsSource(res.source);
      setModelsError(res.error ?? null);
      if ((res.source === "live" || res.source === "catalog") && res.models.length > 0) {
        modelCacheRef.current.set(cacheKey, { models: res.models, source: res.source });
        const currentModelExists = res.models.some((m) => m.id === target.model);
        const isStaleDefault = target.model === DEFAULT_MODELS_BY_PROVIDER[provider];
        if (!currentModelExists || (options?.autoSelectLatest && isStaleDefault)) {
          updateSettings({ model: res.models[0].id });
        }
      }
    } finally {
      setLoadingModels(false);
    }
  };

  // Auto-pull latest models whenever settings are open (even before an API key is pasted,
  // via the live public models.dev catalog, and upgraded to direct provider API once keyed).
  useEffect(() => {
    if (!showSettings) return;
    if (settings.provider === "local") return;
    const delayMs = settings.apiKey.trim().length > 0 ? 450 : 60;
    const timer = window.setTimeout(() => {
      void refreshProviderModels(settings, { autoSelectLatest: true });
    }, delayMs);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showSettings, settings.provider, settings.apiKey, settings.baseUrl]);

  const handleProviderChange = (provider: AiProviderKind) => {
    setCustomModelMode(false);
    setModelsError(null);
    setModelOptions(FALLBACK_MODELS_BY_PROVIDER[provider]);
    setModelsSource("fallback");
    updateSettings({
      provider,
      model: DEFAULT_MODELS_BY_PROVIDER[provider],
      baseUrl: DEFAULT_BASE_URLS_BY_PROVIDER[provider],
    });
  };

  const handlePlan = async (overridePrompt?: string) => {
    const text = (overridePrompt ?? prompt).trim();
    if (!text || planning) return;
    if (overridePrompt) setPrompt(overridePrompt);
    setPlanning(true);
    setStatusNote(null);
    try {
      const nextPlan = await generateAiDirectorPlan(text, getSnapshot(), settings);
      setPlan(nextPlan);
      if (nextPlan.steps.length === 0) {
        setStatusNote({
          kind: "err",
          text: nextPlan.warnings?.[0] ?? "No executable steps generated.",
        });
      }
    } catch (err) {
      setStatusNote({
        kind: "err",
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPlanning(false);
    }
  };

  const handleExecutePlan = async () => {
    if (!plan || executing) return;
    const activeSteps = plan.steps.filter((s) => s.enabled);
    if (activeSteps.length === 0) return;

    setExecuting(true);
    setStatusNote(null);
    try {
      const commands = settings.autoSnapshotBeforeRun
        ? [
            {
              type: "project.saveSnapshot" as const,
              name: `Before AI: ${plan.prompt.slice(0, 28)}`,
            },
            ...activeSteps.map((s) => s.command),
          ]
        : activeSteps.map((s) => s.command);

      const res = await commandBus.executeBatch(commands, { source: "ai" });
      if (res.ok) {
        const hasRedactStep = activeSteps.some((s) => s.command.type === "overlay.redactSensitive");
        const richSummary = [...res.results]
          .reverse()
          .map((r) => (r.result.data as { summary?: string } | undefined)?.summary)
          .find((s): s is string => typeof s === "string" && s.length > 0);
        if (!hasRedactStep) {
          setStatusNote({
            kind: "ok",
            text:
              richSummary ??
              `Applied ${activeSteps.length} step${activeSteps.length === 1 ? "" : "s"} — Ctrl+Z or Snapshots to revert.`,
          });
        }
        setPlan(null);
        setPrompt("");
      } else {
        const failed = res.results.find((r) => !r.result.ok);
        setStatusNote({
          kind: "err",
          text: failed?.result.error ?? "Plan stopped due to a failed step.",
        });
      }
    } finally {
      setExecuting(false);
    }
  };

  const toggleStep = (stepId: string) => {
    setPlan((prev) =>
      prev
        ? {
            ...prev,
            steps: prev.steps.map((s) => (s.id === stepId ? { ...s, enabled: !s.enabled } : s)),
          }
        : null
    );
  };

  const selectedClipIds =
    editor.selection?.kind === "clip" ? editor.selection.ids : [];
  const selectedClipScopeLabel = (() => {
    if (selectedClipIds.length === 1) {
      const idx = editor.editStore.clips.findIndex((c) => c.id === selectedClipIds[0]);
      return idx >= 0 ? `Clip ${idx + 1}` : "Selected clip";
    }
    if (selectedClipIds.length > 1) return `${selectedClipIds.length} selected clips`;
    return "This clip";
  })();

  const setRedactStepScope = (stepId: string, nextScope: "all" | "current") => {
    setPlan((prev) =>
      prev
        ? {
            ...prev,
            steps: prev.steps.map((s) => {
              if (s.id !== stepId || s.command.type !== "overlay.redactSensitive") return s;
              const nextClipIds =
                nextScope === "current" && selectedClipIds.length > 0
                  ? [...selectedClipIds]
                  : undefined;
              const scopeText = nextScope === "all" ? "whole video" : selectedClipScopeLabel;
              const updatedDesc = s.description.replace(/\([^)]*\)/, `(${scopeText})`);
              return {
                ...s,
                description: updatedDesc,
                command: {
                  ...s.command,
                  scope: nextScope,
                  clipIds: nextClipIds,
                },
              };
            }),
          }
        : null
    );
  };

  const handleToggleMcp = async () => {
    if (mcpBusy) return;
    setMcpBusy(true);
    try {
      const next = mcpStatus.running
        ? await invoke<EditorMcpStatus>("editor_mcp_stop")
        : await invoke<EditorMcpStatus>("editor_mcp_start", { port: null });
      setMcpStatus(next);
    } catch (err) {
      setStatusNote({
        kind: "err",
        text: `MCP bridge error: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setMcpBusy(false);
    }
  };

  const handleCopyMcpConfig = async () => {
    if (!mcpStatus.mcpEndpoint || !mcpStatus.token) return;
    const config = {
      mcpServers: {
        briefcast: {
          url: mcpStatus.mcpEndpoint,
          headers: {
            Authorization: `Bearer ${mcpStatus.token}`,
          },
        },
      },
    };
    try {
      await navigator.clipboard.writeText(JSON.stringify(config, null, 2));
      setCopiedConfig(true);
      window.setTimeout(() => setCopiedConfig(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <div className="flex-1 min-h-0 overflow-y-auto px-3 pt-2.5 pb-5 space-y-3 overscroll-contain">
      {/* Header + Provider Selector Toggle */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 min-w-0">
          <IoSparklesOutline size={14} className="text-purple-300 shrink-0" />
          <span className="text-[11px] font-semibold text-neutral-100 truncate">AI Director</span>
          <span className="px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-200 text-[9px] font-medium truncate">
            {settings.provider === "local" ? "Offline" : settings.provider}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setShowSettings((v) => !v)}
          title="Configure AI provider (Offline / Gemini / Claude / OpenAI / Ollama)"
          className={`p-1 rounded transition-colors ${
            showSettings
              ? "bg-white/15 text-white"
              : "text-neutral-400 hover:text-white hover:bg-white/10"
          }`}
        >
          <IoSettingsOutline size={14} />
        </button>
      </div>

      {/* Provider Settings Drawer */}
      {showSettings && (
        <div className="p-2.5 rounded-xl bg-white/[0.04] border border-white/10 space-y-2 text-[11px]">
          <div className="space-y-1">
            <label className="block text-[10px] text-neutral-400">Engine / Provider</label>
            <select
              value={settings.provider}
              onChange={(e) => handleProviderChange(e.target.value as AiProviderKind)}
              className="w-full px-2 py-1.5 rounded-lg bg-[#18181f] border border-white/10 text-[11px] text-neutral-100"
            >
              {(Object.keys(PROVIDER_LABELS) as AiProviderKind[]).map((p) => (
                <option key={p} value={p}>
                  {PROVIDER_LABELS[p]}
                </option>
              ))}
            </select>
          </div>

          {settings.provider !== "local" && (
            <>
              {settings.provider !== "ollama" && (
                <div className="space-y-1">
                  <label className="block text-[10px] text-neutral-400">
                    API Key (stored locally on this PC only)
                  </label>
                  <input
                    type="password"
                    value={settings.apiKey}
                    onChange={(e) => updateSettings({ apiKey: e.target.value })}
                    placeholder="Paste your key to auto-pull live models…"
                    className="w-full px-2 py-1 rounded-md bg-black/40 border border-white/10 text-[11px] text-neutral-100"
                  />
                </div>
              )}

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-1.5 text-[10px] text-neutral-400">
                    <span>Model</span>
                    {modelsSource === "live" && (
                      <span className="px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-300 text-[9px] font-medium">
                        Live API · {modelOptions.length}
                      </span>
                    )}
                    {modelsSource === "catalog" && (
                      <span className="px-1.5 py-0.2 rounded bg-sky-500/20 text-sky-300 text-[9px] font-medium">
                        Auto-synced · {modelOptions.length}
                      </span>
                    )}
                    {loadingModels && (
                      <span className="text-[9px] text-purple-300">Fetching latest…</span>
                    )}
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setCustomModelMode((v) => !v)}
                      className="text-[9.5px] text-neutral-400 hover:text-white px-1"
                    >
                      {customModelMode ? "List" : "Custom"}
                    </button>
                    <button
                      type="button"
                      disabled={loadingModels}
                      onClick={() =>
                        void refreshProviderModels(settings, { force: true, autoSelectLatest: true })
                      }
                      title="Refresh latest released models now"
                      className="p-0.5 rounded text-neutral-400 hover:text-white hover:bg-white/10 disabled:opacity-40 transition-colors"
                    >
                      <IoRefreshOutline
                        size={12}
                        className={loadingModels ? "animate-spin" : ""}
                      />
                    </button>
                  </div>
                </div>

                {customModelMode ? (
                  <input
                    type="text"
                    value={settings.model}
                    onChange={(e) => updateSettings({ model: e.target.value })}
                    placeholder="Enter exact model ID…"
                    className="w-full px-2 py-1 rounded-md bg-black/40 border border-white/10 text-[11px] text-neutral-100"
                  />
                ) : (
                  <select
                    value={settings.model}
                    onChange={(e) => updateSettings({ model: e.target.value })}
                    className="w-full px-2 py-1.5 rounded-lg bg-[#18181f] border border-white/10 text-[11px] text-neutral-100"
                  >
                    {!modelOptions.some((m) => m.id === settings.model) && settings.model && (
                      <option value={settings.model}>{settings.model} (current)</option>
                    )}
                    {modelOptions.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                )}

                {modelsError && (
                  <div className="text-[9.5px] text-amber-300/90 leading-snug">
                    {modelsError}
                  </div>
                )}
              </div>

              <div className="space-y-1">
                <label className="block text-[10px] text-neutral-400">Endpoint Base URL</label>
                <input
                  type="text"
                  value={settings.baseUrl}
                  onChange={(e) => updateSettings({ baseUrl: e.target.value })}
                  className="w-full px-2 py-1 rounded-md bg-black/40 border border-white/10 text-[10.5px] font-mono text-neutral-200"
                />
              </div>
            </>
          )}

          <label className="flex items-center gap-2 pt-1 text-[10.5px] text-neutral-300 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.autoSnapshotBeforeRun}
              onChange={(e) => updateSettings({ autoSnapshotBeforeRun: e.target.checked })}
              className="accent-purple-500"
            />
            Auto-save snapshot before running plan
          </label>
        </div>
      )}

      {/* Prompt Input */}
      <div className="space-y-1.5">
        <textarea
          ref={promptRef}
          rows={3}
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
              e.preventDefault();
              void handlePlan();
            }
          }}
          placeholder='Describe an edit… e.g. "Apply film look, add crossfades, and add title \"Launch\" at 0s"'
          className="w-full p-2.5 rounded-xl bg-white/[0.05] border border-white/10 text-[11.5px] text-white placeholder:text-neutral-500 focus:outline-none focus:border-purple-400/70 resize-none leading-snug"
        />
        <button
          type="button"
          disabled={planning || !prompt.trim()}
          onClick={() => void handlePlan()}
          className="w-full py-1.5 rounded-lg bg-purple-600 hover:bg-purple-500 disabled:bg-white/10 disabled:text-neutral-500 text-white text-[11.5px] font-semibold flex items-center justify-center gap-1.5 transition-colors"
        >
          <IoSparklesOutline size={13} />
          {planning ? "Planning edits…" : "Generate Edit Plan (Ctrl+Enter)"}
        </button>
      </div>

      {/* Quick Prompt Chips */}
      {!plan && (
        <div className="flex flex-wrap gap-1">
          {QUICK_PROMPTS.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => void handlePlan(q)}
              className="px-2 py-1 rounded-md bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] text-[10px] text-neutral-300 text-left transition-colors"
            >
              {q}
            </button>
          ))}
        </div>
      )}

      {/* Live Privacy Redaction Progress & Detected Finds Report */}
      {redactProgress && redactProgress.phase === "scanning" && (
        <div className="p-2.5 rounded-xl bg-sky-950/45 border border-sky-400/40 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <IoScanOutline size={14} className="text-sky-300 animate-pulse shrink-0" />
              <span className="text-[11px] font-semibold text-sky-100 truncate">
                {redactProgress.label}…
              </span>
            </div>
            <span className="shrink-0 px-1.5 py-0.5 rounded-full bg-sky-500/25 border border-sky-400/45 text-[10px] font-mono font-semibold text-sky-100 tabular-nums">
              {redactProgress.found} found
            </span>
          </div>

          <div className="space-y-1">
            <div className="h-1.5 w-full rounded-full bg-black/50 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-sky-400 to-emerald-400 transition-[width] duration-150"
                style={{ width: `${Math.max(4, Math.min(100, Math.round(redactProgress.progress * 100)))}%` }}
              />
            </div>
            <div className="flex items-center justify-between text-[9.5px] text-sky-200/75 tabular-nums">
              <span>Running offline OCR &amp; pattern matching</span>
              <span className="font-mono">{Math.round(redactProgress.progress * 100)}%</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() =>
              window.dispatchEvent(
                new CustomEvent("briefcast:redact-cancel", {
                  detail: { jobId: redactProgress.jobId },
                })
              )
            }
            className="w-full py-1 rounded-lg bg-white/[0.06] hover:bg-rose-500/25 border border-white/10 hover:border-rose-400/40 text-[10.5px] font-medium text-neutral-200 hover:text-rose-100 transition-colors"
          >
            Cancel Scan
          </button>
        </div>
      )}

      {redactProgress && redactProgress.phase === "done" && (
        <div className="p-2.5 rounded-xl bg-emerald-950/35 border border-emerald-400/40 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <IoShieldCheckmarkOutline size={15} className="text-emerald-300 shrink-0" />
              <div className="min-w-0">
                <div className="text-[11px] font-semibold text-emerald-100 leading-tight">
                  {redactProgress.found > 0
                    ? `Blurred ${redactProgress.found} detected ${redactProgress.found === 1 ? "find" : "finds"}`
                    : "No sensitive data detected"}
                </div>
                <div className="text-[9.5px] text-emerald-200/65 tabular-nums">
                  {redactProgress.ocrFrames} OCR frame{redactProgress.ocrFrames === 1 ? "" : "s"} ·{" "}
                  {redactProgress.scannedFrames} sampled · Ctrl+Z to undo
                </div>
              </div>
            </div>
            <button
              type="button"
              title="Dismiss report"
              onClick={() => setRedactProgress(null)}
              className="p-0.5 rounded hover:bg-white/10 text-neutral-400 hover:text-white shrink-0"
            >
              <IoCloseOutline size={14} />
            </button>
          </div>

          {/* Per-category counts */}
          {Object.entries(redactProgress.counts).some(([, n]) => n > 0) && (
            <div className="flex flex-wrap gap-1">
              {Object.entries(redactProgress.counts)
                .filter(([, n]) => n > 0)
                .map(([kind, count]) => {
                  const meta = FINDING_KIND_META[kind] ?? FINDING_KIND_META.custom;
                  return (
                    <span
                      key={kind}
                      className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold tabular-nums ${meta.badgeClass}`}
                    >
                      {count} {count === 1 ? meta.label : meta.plural}
                    </span>
                  );
                })}
            </div>
          )}

          {/* Click-to-jump detected matches list */}
          {redactProgress.findings.length > 0 && (
            <div className="space-y-1 max-h-40 overflow-y-auto pr-0.5">
              {redactProgress.findings.map((f, idx) => {
                const meta = FINDING_KIND_META[f.kind] ?? FINDING_KIND_META.custom;
                return (
                  <button
                    key={`${f.kind}-${idx}-${f.startTime}`}
                    type="button"
                    title="Jump playhead here to verify blur"
                    onClick={() =>
                      void commandBus.dispatch(
                        { type: "transport.seek", outputTime: f.startTime + 0.05 },
                        "inspector"
                      )
                    }
                    className="w-full px-2 py-1 rounded-md bg-black/35 hover:bg-black/55 border border-white/[0.07] hover:border-emerald-400/45 flex items-center justify-between gap-2 text-left transition-colors"
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      <IoEyeOffOutline size={11} className="text-emerald-300 shrink-0" />
                      <span
                        className={`px-1 py-px rounded border text-[8.5px] font-semibold uppercase shrink-0 ${meta.badgeClass}`}
                      >
                        {meta.label}
                      </span>
                      <span className="font-mono text-[10px] text-neutral-200 truncate">
                        {f.preview}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-[9.5px] text-neutral-400 tabular-nums">
                      {fmtTime(f.startTime)}–{fmtTime(f.endTime)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {redactProgress.found > 0 && (
            <button
              type="button"
              onClick={() => {
                void commandBus.dispatch({ type: "overlay.clearBlurs" }, "inspector");
                setRedactProgress(null);
              }}
              className="w-full py-1 rounded-lg bg-white/[0.05] hover:bg-rose-500/20 border border-white/10 hover:border-rose-400/35 text-[10px] font-medium text-neutral-300 hover:text-rose-200 flex items-center justify-center gap-1 transition-colors"
            >
              <IoTrashOutline size={11} /> Clear All Blurs
            </button>
          )}
        </div>
      )}

      {/* Status Notice */}
      {statusNote && (
        <div
          className={`p-2 rounded-lg text-[10.5px] border leading-snug ${
            statusNote.kind === "ok"
              ? "bg-emerald-500/15 border-emerald-400/35 text-emerald-200"
              : "bg-red-500/15 border-red-400/35 text-red-200"
          }`}
        >
          {statusNote.text}
        </div>
      )}

      {/* Interactive Plan Preview Card */}
      {plan && (
        <div className="p-2.5 rounded-xl bg-purple-950/35 border border-purple-400/40 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="text-[11px] font-semibold text-purple-100 leading-snug">
              {plan.summary}
            </div>
            <button
              type="button"
              onClick={() => setPlan(null)}
              className="text-[10px] text-neutral-400 hover:text-white shrink-0"
            >
              Dismiss
            </button>
          </div>

          <div className="space-y-1">
            {plan.steps.map((step) => (
              <div
                key={step.id}
                className="px-2 py-1.5 rounded-lg bg-black/30 border border-white/[0.06] space-y-1.5 text-[10.5px]"
              >
                <label className="flex items-start gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={step.enabled}
                    onChange={() => toggleStep(step.id)}
                    className="mt-0.5 accent-purple-500"
                  />
                  <div className="min-w-0">
                    <div className="text-neutral-100 leading-snug">{step.description}</div>
                    <div className="text-[9.5px] font-mono text-neutral-500 truncate">
                      {step.command.type}
                    </div>
                  </div>
                </label>
                {step.command.type === "overlay.redactSensitive" && (
                  <div className="pl-5 flex items-center gap-1">
                    {(
                      [
                        ["all", "Whole video"],
                        ["current", selectedClipScopeLabel],
                      ] as const
                    ).map(([val, lbl]) => {
                      const active =
                        step.command.type === "overlay.redactSensitive" &&
                        (step.command.scope ?? "all") === val;
                      return (
                        <button
                          key={val}
                          type="button"
                          onClick={() => setRedactStepScope(step.id, val)}
                          className={`px-2 py-0.5 rounded text-[9.5px] font-medium transition-colors ${
                            active
                              ? "bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/45"
                              : "bg-white/[0.04] text-neutral-400 hover:text-white hover:bg-white/[0.08]"
                          }`}
                        >
                          {lbl}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ))}
          </div>

          {plan.warnings && plan.warnings.length > 0 && (
            <div className="text-[10px] text-amber-300/90 space-y-0.5">
              {plan.warnings.map((w, i) => (
                <div key={i}>• {w}</div>
              ))}
            </div>
          )}

          {plan.steps.some((s) => s.enabled) && (
            <button
              type="button"
              disabled={executing}
              onClick={() => void handleExecutePlan()}
              className="w-full py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-[11px] font-semibold flex items-center justify-center gap-1.5"
            >
              <IoCheckmarkCircleOutline size={14} />
              {executing
                ? "Applying…"
                : `Apply ${plan.steps.filter((s) => s.enabled).length} Step(s)`}
            </button>
          )}
        </div>
      )}

      {/* Local MCP Server Bridge Card */}
      <div className="p-2.5 rounded-xl bg-white/[0.03] border border-white/10 space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <IoTerminalOutline size={14} className="text-blue-300" />
            <span className="text-[11px] font-semibold text-neutral-100">
              Local Agent MCP Bridge
            </span>
          </div>
          <span
            className={`px-1.5 py-0.5 rounded-full text-[9px] font-semibold ${
              mcpStatus.running
                ? "bg-emerald-500/20 text-emerald-300"
                : "bg-white/10 text-neutral-400"
            }`}
          >
            {mcpStatus.running ? `127.0.0.1:${mcpStatus.port}` : "Stopped"}
          </span>
        </div>

        <p className="text-[10px] text-neutral-400 leading-relaxed">
          Let external AI agents (Antigravity, Claude Code, Cursor, Codex) inspect this project and
          edit your open timeline live over loopback MCP.
        </p>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={mcpBusy}
            onClick={() => void handleToggleMcp()}
            className={`flex-1 py-1.5 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1.5 border transition-colors ${
              mcpStatus.running
                ? "bg-red-500/15 hover:bg-red-500/25 border-red-400/35 text-red-200"
                : "bg-blue-600/20 hover:bg-blue-600/30 border-blue-400/35 text-blue-200"
            }`}
          >
            {mcpStatus.running ? <IoStopOutline size={13} /> : <IoPlayOutline size={13} />}
            {mcpStatus.running ? "Stop Server" : "Start MCP Server"}
          </button>

          {mcpStatus.running && (
            <button
              type="button"
              onClick={() => void handleCopyMcpConfig()}
              className="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-[10.5px] text-neutral-200 flex items-center gap-1"
            >
              <IoCopyOutline size={12} />
              {copiedConfig ? "Copied!" : "MCP Config"}
            </button>
          )}
        </div>

        {mcpStatus.running && mcpStatus.mcpEndpoint && (
          <div className="px-2 py-1.5 rounded-md bg-black/45 border border-white/[0.07] font-mono text-[9.5px] text-neutral-300 space-y-0.5 break-all">
            <div>POST {mcpStatus.mcpEndpoint}</div>
            <div className="text-neutral-500">
              Bearer {mcpStatus.token ? `${mcpStatus.token.slice(0, 8)}••••••••` : ""}
            </div>
          </div>
        )}
      </div>

      {/* Collapsible Live Command Stream */}
      <div className="pt-1 border-t border-white/[0.07] space-y-1.5">
        <button
          type="button"
          onClick={() => setShowAudit((v) => !v)}
          className="w-full flex items-center justify-between text-[10.5px] text-neutral-400 hover:text-neutral-200"
        >
          <span className="flex items-center gap-1 font-medium">
            {showAudit ? <IoChevronDown size={12} /> : <IoChevronForward size={12} />}
            Command Stream ({auditEntries.length})
          </span>
          {auditEntries.length > 0 && showAudit && (
            <span
              onClick={(e) => {
                e.stopPropagation();
                commandBus.clearAuditLog();
                setAuditEntries([]);
              }}
              className="text-[10px] text-neutral-500 hover:text-white"
            >
              Clear
            </span>
          )}
        </button>

        {showAudit && (
          <div ref={auditSectionRef} className="space-y-1 max-h-40 overflow-y-auto pb-1">
            {auditEntries.length === 0 ? (
              <div className="text-[10px] text-neutral-500 px-1">No commands yet.</div>
            ) : (
              [...auditEntries]
                .reverse()
                .slice(0, 20)
                .map((entry) => (
                  <div
                    key={entry.id}
                    className="px-2 py-1 rounded bg-white/[0.03] border border-white/[0.06] flex items-center justify-between gap-2 text-[9.5px] font-mono"
                  >
                    <span className="truncate text-neutral-200">{entry.command.type}</span>
                    <span
                      className={`shrink-0 px-1 py-0.5 rounded text-[8.5px] ${
                        entry.result.ok
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "bg-red-500/20 text-red-300"
                      }`}
                    >
                      {entry.meta.source}
                    </span>
                  </div>
                ))
            )}
          </div>
        )}

        <button
          type="button"
          onClick={() => setShowSnapshotJson((v) => !v)}
          className="w-full flex items-center justify-between text-[10.5px] text-neutral-400 hover:text-neutral-200"
        >
          <span className="flex items-center gap-1 font-medium">
            {showSnapshotJson ? <IoChevronDown size={12} /> : <IoChevronForward size={12} />}
            Project Snapshot JSON (v1)
          </span>
        </button>

        {showSnapshotJson && (
          <pre
            ref={snapshotSectionRef}
            className="p-2 rounded-lg bg-black/60 border border-white/10 text-[9.5px] font-mono text-neutral-300 overflow-x-auto max-h-56"
          >
            {JSON.stringify(getSnapshot(), null, 2)}
          </pre>
        )}
      </div>
    </div>
  );
};

export default AiDirectorPanel;
