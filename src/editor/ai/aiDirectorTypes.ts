// src/editor/ai/aiDirectorTypes.ts
//
// Core types and persistent settings for Briefcast's In-App AI Director & Local MCP Bridge.

import type { EditorCommand } from "../editorCommands";

export type AiProviderKind = "local" | "gemini" | "openai" | "anthropic" | "deepseek" | "ollama";

export interface AiDirectorSettings {
  provider: AiProviderKind;
  apiKey: string;
  model: string;
  baseUrl: string;
  /** Automatically save a named timeline snapshot before executing any AI batch. */
  autoSnapshotBeforeRun: boolean;
}

export interface AiPlanStep {
  id: string;
  description: string;
  command: EditorCommand;
  enabled: boolean;
}

export interface AiDirectorPlan {
  id: string;
  prompt: string;
  summary: string;
  provider: AiProviderKind;
  createdAt: number;
  steps: AiPlanStep[];
  warnings?: string[];
}

export interface EditorMcpStatus {
  running: boolean;
  url: string | null;
  mcpEndpoint: string | null;
  port: number | null;
  token: string | null;
  connectionFile?: string | null;
}

export interface ProviderModelOption {
  id: string;
  label: string;
  createdAt?: number;
}

export const AI_SETTINGS_STORAGE_KEY = "briefcast.editor.ai.v1";

export const DEFAULT_MODELS_BY_PROVIDER: Record<AiProviderKind, string> = {
  local: "briefcast-offline-v1",
  gemini: "gemini-2.5-flash",
  openai: "gpt-4.1-mini",
  anthropic: "claude-sonnet-4-20250514",
  deepseek: "deepseek-chat",
  ollama: "llama3.1",
};

export const FALLBACK_MODELS_BY_PROVIDER: Record<AiProviderKind, ProviderModelOption[]> = {
  local: [{ id: "briefcast-offline-v1", label: "Briefcast Offline Smart Planner" }],
  gemini: [
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash" },
    { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
    { id: "gemini-2.0-flash", label: "Gemini 2.0 Flash" },
  ],
  openai: [
    { id: "gpt-4.1-mini", label: "GPT-4.1 mini" },
    { id: "gpt-4.1", label: "GPT-4.1" },
    { id: "gpt-4o-mini", label: "GPT-4o mini" },
    { id: "gpt-4o", label: "GPT-4o" },
  ],
  anthropic: [
    { id: "claude-sonnet-4-20250514", label: "Claude Sonnet 4" },
    { id: "claude-3-7-sonnet-20250219", label: "Claude 3.7 Sonnet" },
    { id: "claude-3-5-haiku-20241022", label: "Claude 3.5 Haiku" },
  ],
  deepseek: [
    { id: "deepseek-chat", label: "DeepSeek Chat" },
    { id: "deepseek-reasoner", label: "DeepSeek Reasoner" },
  ],
  ollama: [
    { id: "llama3.1", label: "Llama 3.1" },
    { id: "qwen2.5", label: "Qwen 2.5" },
    { id: "mistral", label: "Mistral" },
  ],
};

export const DEFAULT_BASE_URLS_BY_PROVIDER: Record<AiProviderKind, string> = {
  local: "",
  gemini: "https://generativelanguage.googleapis.com",
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  deepseek: "https://api.deepseek.com/v1",
  ollama: "http://127.0.0.1:11434",
};

export const DEFAULT_AI_SETTINGS: AiDirectorSettings = {
  provider: "local",
  apiKey: "",
  model: DEFAULT_MODELS_BY_PROVIDER.local,
  baseUrl: "",
  autoSnapshotBeforeRun: true,
};

const VALID_PROVIDERS: readonly AiProviderKind[] = [
  "local",
  "gemini",
  "openai",
  "anthropic",
  "deepseek",
  "ollama",
];

export function loadAiDirectorSettings(storage?: Pick<Storage, "getItem">): AiDirectorSettings {
  const store = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
  if (!store) return { ...DEFAULT_AI_SETTINGS };
  try {
    const raw = store.getItem(AI_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AI_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AiDirectorSettings>;
    const provider: AiProviderKind = VALID_PROVIDERS.includes(parsed.provider as AiProviderKind)
      ? (parsed.provider as AiProviderKind)
      : "local";
    return {
      provider,
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
      model:
        typeof parsed.model === "string" && parsed.model.trim()
          ? parsed.model.trim()
          : DEFAULT_MODELS_BY_PROVIDER[provider],
      baseUrl:
        typeof parsed.baseUrl === "string"
          ? parsed.baseUrl.trim()
          : DEFAULT_BASE_URLS_BY_PROVIDER[provider],
      autoSnapshotBeforeRun:
        typeof parsed.autoSnapshotBeforeRun === "boolean" ? parsed.autoSnapshotBeforeRun : true,
    };
  } catch {
    return { ...DEFAULT_AI_SETTINGS };
  }
}

export function saveAiDirectorSettings(
  settings: AiDirectorSettings,
  storage?: Pick<Storage, "setItem">
): void {
  const store = storage ?? (typeof window !== "undefined" ? window.localStorage : undefined);
  if (!store) return;
  try {
    store.setItem(AI_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage errors
  }
}
