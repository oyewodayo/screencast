// src/editor/ai/aiProviderClient.ts
//
// Unified AI Director planner supporting:
//   - "local"     : 100% offline zero-key smart planner (localSmartPlanner.ts)
//   - "gemini"    : Google Gemini generateContent API (BYOK)
//   - "openai"    : OpenAI / OpenAI-compatible Chat Completions API (BYOK)
//   - "anthropic" : Anthropic Messages API (BYOK)
//   - "ollama"    : Local Ollama /api/chat (100% offline local LLM)
//
// Uses Tauri's Rust `editor_mcp_http_post` command when running inside Briefcast
// (avoiding WebView2 CORS blocks), falling back to global `fetch` in browser/tests.

import { invoke } from "@tauri-apps/api/core";
import type { EditorProjectSnapshot } from "../editorTypes";
import {
  EDITOR_COMMAND_SCHEMA_GUIDE,
  extractJsonPlanFromText,
  validateEditorCommand,
} from "./aiCommandValidator";
import {
  DEFAULT_BASE_URLS_BY_PROVIDER,
  DEFAULT_MODELS_BY_PROVIDER,
  FALLBACK_MODELS_BY_PROVIDER,
  type AiDirectorPlan,
  type AiDirectorSettings,
  type AiPlanStep,
  type AiProviderKind,
  type ProviderModelOption,
} from "./aiDirectorTypes";
import { planLocally } from "./localSmartPlanner";

interface HttpPostResult {
  status: number;
  body: string;
}

async function postJson(
  url: string,
  headers: Record<string, string>,
  payload: unknown
): Promise<HttpPostResult> {
  const body = JSON.stringify(payload);
  // Prefer Tauri's reqwest bridge so CORS never blocks Claude/OpenAI/Ollama from WebView2.
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    return invoke<HttpPostResult>("editor_mcp_http_post", { url, headers, body });
  }
  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body,
  });
  return { status: resp.status, body: await resp.text() };
}

async function getJson(
  url: string,
  headers: Record<string, string>
): Promise<HttpPostResult> {
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    return invoke<HttpPostResult>("editor_mcp_http_get", { url, headers });
  }
  const resp = await fetch(url, { method: "GET", headers });
  return { status: resp.status, body: await resp.text() };
}

const OPENAI_NON_CHAT_RE =
  /(embedding|whisper|tts|dall-e|moderation|realtime|transcribe|sora|babbage|davinci|audio|search|codex-mini-latest-internal|image)/i;

const PUBLIC_MODELS_CATALOG_URL = "https://models.dev/api.json";
const MODELS_CATALOG_STORAGE_KEY = "briefcast.editor.models_catalog.v2";
const MODELS_CATALOG_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

type CatalogProviderKey = "anthropic" | "gemini" | "openai" | "deepseek";
export type ParsedModelsCatalog = Record<CatalogProviderKey, ProviderModelOption[]>;

let memoryCatalogCache: { fetchedAt: number; data: ParsedModelsCatalog } | null = null;
let inflightCatalogPromise: Promise<ParsedModelsCatalog | null> | null = null;

function geminiModelRank(id: string): number {
  // Higher score = newer / more preferred for JSON edit planning.
  const verMatch = id.match(/gemini-(\d+)(?:\.(\d+))?/i);
  const major = verMatch ? Number(verMatch[1]) : 0;
  const minor = verMatch && verMatch[2] ? Number(verMatch[2]) : 0;
  let score = major * 1000 + minor * 100;
  if (/flash/i.test(id)) score += 20;
  if (/pro/i.test(id)) score += 15;
  if (/lite/i.test(id)) score -= 5;
  if (/(preview|exp)/i.test(id)) score -= 2;
  if (/(thinking|audio|image|tts|robotics|computer-use)/i.test(id)) score -= 40;
  return score;
}

function openaiModelRank(id: string): number {
  const lower = id.toLowerCase();
  const gptVer = lower.match(/^gpt-(\d+)(?:\.(\d+))?/);
  if (gptVer) {
    const major = Number(gptVer[1]);
    const minor = gptVer[2] ? Number(gptVer[2]) : 0;
    let score = major * 100 + minor * 10;
    if (lower.includes("-healthcare")) score -= 25;
    return score;
  }
  const oVer = lower.match(/^o(\d+)/);
  if (oVer) return 380 + Number(oVer[1]) * 20;
  return 100;
}

function isNonChatModelId(id: string): boolean {
  return /(embedding|whisper|tts|dall-e|moderation|realtime|transcribe|sora|babbage|davinci|imagen|veo|aqa|robotics|computer-use)/i.test(
    id
  );
}

/**
 * Parses the live public https://models.dev/api.json registry into newest-first
 * selectable model lists for Anthropic, Google Gemini, and OpenAI (zero API key required).
 */
export function parseModelsDevCatalog(rawBody: string): ParsedModelsCatalog {
  const parsed = JSON.parse(rawBody) as Record<string, unknown>;
  const root =
    parsed.providers && typeof parsed.providers === "object"
      ? (parsed.providers as Record<string, unknown>)
      : parsed;

  const mapProvider = (
    remoteKey: string,
    localProvider: CatalogProviderKey
  ): ProviderModelOption[] => {
    const entry = root[remoteKey] as Record<string, unknown> | undefined;
    const modelsObj =
      entry && entry.models && typeof entry.models === "object"
        ? (entry.models as Record<string, Record<string, unknown>>)
        : null;
    if (!modelsObj) return [];

    const items: ProviderModelOption[] = [];
    for (const [key, m] of Object.entries(modelsObj)) {
      if (!m || typeof m !== "object") continue;
      if (m.status === "deprecated") continue;
      const id = (typeof m.id === "string" && m.id.trim()) || key.trim();
      if (!id || isNonChatModelId(id)) continue;

      const modalities = m.modalities as Record<string, unknown> | undefined;
      if (modalities && Array.isArray(modalities.output) && !modalities.output.includes("text")) {
        continue;
      }

      const name = typeof m.name === "string" && m.name.trim() ? m.name.trim() : id;
      const releaseMs =
        typeof m.release_date === "string" && m.release_date.trim()
          ? Date.parse(m.release_date)
          : undefined;
      const createdAt = Number.isFinite(releaseMs) ? releaseMs : undefined;

      items.push({
        id,
        label: name === id ? id : `${name} (${id})`,
        createdAt,
      });
    }

    return items.sort((a, b) => {
      const dateDiff = (b.createdAt ?? 0) - (a.createdAt ?? 0);
      if (dateDiff !== 0) return dateDiff;
      if (localProvider === "openai") return openaiModelRank(b.id) - openaiModelRank(a.id);
      if (localProvider === "gemini") return geminiModelRank(b.id) - geminiModelRank(a.id);
      return a.id.localeCompare(b.id);
    });
  };

  return {
    anthropic: mapProvider("anthropic", "anthropic"),
    gemini: mapProvider("google", "gemini"),
    openai: mapProvider("openai", "openai"),
    deepseek: mapProvider("deepseek", "deepseek"),
  };
}

function readCachedCatalog(): { fetchedAt: number; data: ParsedModelsCatalog } | null {
  if (memoryCatalogCache) return memoryCatalogCache;
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(MODELS_CATALOG_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { fetchedAt?: number; data?: ParsedModelsCatalog };
    if (
      typeof parsed.fetchedAt === "number" &&
      parsed.data &&
      Array.isArray(parsed.data.anthropic) &&
      Array.isArray(parsed.data.gemini) &&
      Array.isArray(parsed.data.openai) &&
      Array.isArray(parsed.data.deepseek)
    ) {
      memoryCatalogCache = { fetchedAt: parsed.fetchedAt, data: parsed.data };
      return memoryCatalogCache;
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

function writeCachedCatalog(data: ParsedModelsCatalog): void {
  const entry = { fetchedAt: Date.now(), data };
  memoryCatalogCache = entry;
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(MODELS_CATALOG_STORAGE_KEY, JSON.stringify(entry));
  } catch {
    // Ignore storage quota errors
  }
}

export async function fetchPublicModelsCatalog(
  force = false
): Promise<ParsedModelsCatalog | null> {
  const cached = readCachedCatalog();
  if (!force && cached && Date.now() - cached.fetchedAt < MODELS_CATALOG_TTL_MS) {
    return cached.data;
  }

  if (!force && inflightCatalogPromise) {
    return inflightCatalogPromise;
  }

  const run = (async () => {
    try {
      const res = await getJson(PUBLIC_MODELS_CATALOG_URL, { Accept: "application/json" });
      if (res.status >= 200 && res.status < 300) {
        const parsed = parseModelsDevCatalog(res.body);
        if (
          parsed.anthropic.length > 0 ||
          parsed.gemini.length > 0 ||
          parsed.openai.length > 0
        ) {
          writeCachedCatalog(parsed);
          return parsed;
        }
      }
    } catch {
      // Fall back to stale cached catalog if offline
    }
    return cached?.data ?? null;
  })();

  inflightCatalogPromise = run;
  try {
    return await run;
  } finally {
    if (inflightCatalogPromise === run) {
      inflightCatalogPromise = null;
    }
  }
}

export function parseProviderModelsResponse(
  provider: AiProviderKind,
  rawBody: string,
  catalogHints?: ProviderModelOption[]
): ProviderModelOption[] {
  const parsed = JSON.parse(rawBody) as Record<string, unknown>;
  const hintById = new Map<string, ProviderModelOption>();
  if (catalogHints) {
    for (const h of catalogHints) hintById.set(h.id, h);
  }

  if (provider === "anthropic") {
    const data = Array.isArray(parsed.data) ? (parsed.data as Array<Record<string, unknown>>) : [];
    return data
      .map((item): ProviderModelOption | null => {
        const id = typeof item.id === "string" ? item.id.trim() : "";
        if (!id) return null;
        const hint = hintById.get(id);
        const displayName =
          typeof item.display_name === "string" && item.display_name.trim()
            ? item.display_name.trim()
            : id;
        const createdAt =
          typeof item.created_at === "string"
            ? Date.parse(item.created_at)
            : hint?.createdAt;
        return {
          id,
          label: displayName === id ? (hint?.label ?? id) : `${displayName} (${id})`,
          createdAt: Number.isFinite(createdAt) ? createdAt : hint?.createdAt,
        };
      })
      .filter((x): x is ProviderModelOption => x !== null)
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }

  if (provider === "openai" || provider === "deepseek") {
    const data = Array.isArray(parsed.data) ? (parsed.data as Array<Record<string, unknown>>) : [];
    const all = data
      .map((item): ProviderModelOption | null => {
        const id = typeof item.id === "string" ? item.id.trim() : "";
        if (!id) return null;
        const hint = hintById.get(id);
        const created =
          typeof item.created === "number" ? item.created * 1000 : hint?.createdAt;
        return { id, label: hint?.label ?? id, createdAt: created };
      })
      .filter((x): x is ProviderModelOption => x !== null);

    const chatOnly = all.filter((m) => !OPENAI_NON_CHAT_RE.test(m.id));
    const list = chatOnly.length > 0 ? chatOnly : all;
    return list.sort((a, b) => {
      const dateDiff = (b.createdAt ?? 0) - (a.createdAt ?? 0);
      if (dateDiff !== 0) return dateDiff;
      return openaiModelRank(b.id) - openaiModelRank(a.id);
    });
  }

  if (provider === "gemini") {
    const models = Array.isArray(parsed.models)
      ? (parsed.models as Array<Record<string, unknown>>)
      : [];
    return models
      .filter((item) => {
        const methods = Array.isArray(item.supportedGenerationMethods)
          ? (item.supportedGenerationMethods as unknown[])
          : [];
        return methods.includes("generateContent");
      })
      .map((item): ProviderModelOption | null => {
        const rawName = typeof item.name === "string" ? item.name.trim() : "";
        const id = rawName.replace(/^models\//, "");
        if (!id || /(embedding|aqa|imagen|veo)/i.test(id)) return null;
        const hint = hintById.get(id);
        const displayName =
          typeof item.displayName === "string" && item.displayName.trim()
            ? item.displayName.trim()
            : id;
        return {
          id,
          label: displayName === id ? (hint?.label ?? id) : `${displayName} (${id})`,
          createdAt: hint?.createdAt,
        };
      })
      .filter((x): x is ProviderModelOption => x !== null)
      .sort((a, b) => {
        const dateDiff = (b.createdAt ?? 0) - (a.createdAt ?? 0);
        if (dateDiff !== 0) return dateDiff;
        return geminiModelRank(b.id) - geminiModelRank(a.id);
      });
  }

  if (provider === "ollama") {
    const models = Array.isArray(parsed.models)
      ? (parsed.models as Array<Record<string, unknown>>)
      : [];
    return models
      .map((item): ProviderModelOption | null => {
        const id =
          typeof item.name === "string"
            ? item.name.trim()
            : typeof item.model === "string"
              ? item.model.trim()
              : "";
        if (!id) return null;
        const modifiedAt =
          typeof item.modified_at === "string" ? Date.parse(item.modified_at) : undefined;
        return {
          id,
          label: id,
          createdAt: Number.isFinite(modifiedAt) ? modifiedAt : undefined,
        };
      })
      .filter((x): x is ProviderModelOption => x !== null)
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  }

  return [...FALLBACK_MODELS_BY_PROVIDER.local];
}

export interface FetchProviderModelsResult {
  models: ProviderModelOption[];
  source: "live" | "catalog" | "fallback";
  error?: string;
}

/**
 * Auto-discovers the latest models for any provider:
 *   1. When an API key is provided (or Ollama is selected), pulls directly from the
 *      official provider API (/v1/models, /v1beta/models, /api/tags) enriched with
 *      release dates from the public models.dev registry.
 *   2. When no API key is entered yet, automatically pulls the live public release
 *      catalog from https://models.dev/api.json (cached 6h) so newly released models
 *      appear immediately with zero configuration.
 */
export async function fetchProviderModels(
  settings: Pick<AiDirectorSettings, "provider" | "apiKey" | "baseUrl">,
  options?: { force?: boolean }
): Promise<FetchProviderModelsResult> {
  const { provider } = settings;
  if (provider === "local") {
    return { models: [...FALLBACK_MODELS_BY_PROVIDER.local], source: "live" };
  }

  const isCatalogProvider = (p: AiProviderKind): p is CatalogProviderKey =>
    p === "anthropic" || p === "gemini" || p === "openai" || p === "deepseek";
  const catalog = isCatalogProvider(provider)
    ? await fetchPublicModelsCatalog(Boolean(options?.force))
    : null;
  const catalogList = catalog && isCatalogProvider(provider) ? catalog[provider] : [];

  const key = settings.apiKey.trim();
  if (provider !== "ollama" && !key) {
    if (catalogList.length > 0) {
      return { models: catalogList, source: "catalog" };
    }
    return {
      models: [...FALLBACK_MODELS_BY_PROVIDER[provider]],
      source: "fallback",
    };
  }

  const baseUrl = (
    settings.baseUrl.trim() || DEFAULT_BASE_URLS_BY_PROVIDER[provider]
  ).replace(/\/+$/, "");

  try {
    let res: HttpPostResult;
    if (provider === "anthropic") {
      res = await getJson(`${baseUrl}/models?limit=100`, {
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
      });
    } else if (provider === "openai" || provider === "deepseek") {
      res = await getJson(`${baseUrl}/models`, {
        Authorization: `Bearer ${key}`,
      });
    } else if (provider === "gemini") {
      res = await getJson(
        `${baseUrl}/v1beta/models?key=${encodeURIComponent(key)}&pageSize=100`,
        {}
      );
    } else {
      res = await getJson(`${baseUrl}/api/tags`, {});
    }

    if (res.status < 200 || res.status >= 300) {
      if (catalogList.length > 0) {
        return {
          models: catalogList,
          source: "catalog",
          error: `Provider HTTP ${res.status} — showing live public catalog`,
        };
      }
      return {
        models: [...FALLBACK_MODELS_BY_PROVIDER[provider]],
        source: "fallback",
        error: `HTTP ${res.status} while listing models`,
      };
    }

    const models = parseProviderModelsResponse(provider, res.body, catalogList);
    if (models.length === 0) {
      if (catalogList.length > 0) {
        return { models: catalogList, source: "catalog" };
      }
      return {
        models: [...FALLBACK_MODELS_BY_PROVIDER[provider]],
        source: "fallback",
        error: "Provider returned 0 compatible models",
      };
    }

    return { models, source: "live" };
  } catch (err) {
    if (catalogList.length > 0) {
      return {
        models: catalogList,
        source: "catalog",
        error: err instanceof Error ? err.message : String(err),
      };
    }
    return {
      models: [...FALLBACK_MODELS_BY_PROVIDER[provider]],
      source: "fallback",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function buildUserMessage(prompt: string, snapshot: EditorProjectSnapshot): string {
  return [
    "CURRENT BRIEFCAST PROJECT SNAPSHOT (JSON):",
    JSON.stringify(snapshot),
    "",
    "USER REQUEST:",
    prompt,
  ].join("\n");
}

function parseProviderText(
  provider: AiDirectorSettings["provider"],
  rawBody: string
): string {
  const parsed = JSON.parse(rawBody) as Record<string, unknown>;
  if (provider === "gemini") {
    const candidates = parsed.candidates as Array<Record<string, unknown>> | undefined;
    const content = candidates?.[0]?.content as Record<string, unknown> | undefined;
    const parts = content?.parts as Array<Record<string, unknown>> | undefined;
    return String(parts?.[0]?.text ?? "");
  }
  if (provider === "anthropic") {
    const content = parsed.content as Array<Record<string, unknown>> | undefined;
    return String(content?.find((b) => b.type === "text")?.text ?? "");
  }
  if (provider === "ollama") {
    const msg = parsed.message as Record<string, unknown> | undefined;
    return String(msg?.content ?? parsed.response ?? "");
  }
  // OpenAI / OpenAI-compatible
  const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
  const msg = choices?.[0]?.message as Record<string, unknown> | undefined;
  return String(msg?.content ?? "");
}

export async function generateAiDirectorPlan(
  prompt: string,
  snapshot: EditorProjectSnapshot,
  settings: AiDirectorSettings
): Promise<AiDirectorPlan> {
  const cleanPrompt = prompt.trim();
  if (!cleanPrompt) {
    throw new Error("Enter an editing instruction first.");
  }

  if (settings.provider === "local") {
    return planLocally(cleanPrompt, snapshot);
  }

  const model = settings.model.trim() || DEFAULT_MODELS_BY_PROVIDER[settings.provider];
  const baseUrl = (
    settings.baseUrl.trim() || DEFAULT_BASE_URLS_BY_PROVIDER[settings.provider]
  ).replace(/\/+$/, "");

  if (settings.provider !== "ollama" && !settings.apiKey.trim()) {
    throw new Error(`Add your ${settings.provider} API key in AI Settings, or switch to Local Offline mode.`);
  }

  const userMessage = buildUserMessage(cleanPrompt, snapshot);
  let res: HttpPostResult;

  if (settings.provider === "gemini") {
    const url = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(settings.apiKey.trim())}`;
    res = await postJson(
      url,
      { "Content-Type": "application/json" },
      {
        systemInstruction: { parts: [{ text: EDITOR_COMMAND_SCHEMA_GUIDE }] },
        contents: [{ role: "user", parts: [{ text: userMessage }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
      }
    );
  } else if (settings.provider === "anthropic") {
    const url = `${baseUrl}/messages`;
    res = await postJson(
      url,
      {
        "Content-Type": "application/json",
        "x-api-key": settings.apiKey.trim(),
        "anthropic-version": "2023-06-01",
      },
      {
        model,
        max_tokens: 2048,
        temperature: 0.2,
        system: EDITOR_COMMAND_SCHEMA_GUIDE,
        messages: [{ role: "user", content: userMessage }],
      }
    );
  } else if (settings.provider === "ollama") {
    const url = `${baseUrl}/api/chat`;
    res = await postJson(
      url,
      { "Content-Type": "application/json" },
      {
        model,
        stream: false,
        format: "json",
        messages: [
          { role: "system", content: EDITOR_COMMAND_SCHEMA_GUIDE },
          { role: "user", content: userMessage },
        ],
      }
    );
  } else {
    const url = `${baseUrl}/chat/completions`;
    res = await postJson(
      url,
      {
        "Content-Type": "application/json",
        Authorization: `Bearer ${settings.apiKey.trim()}`,
      },
      {
        model,
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: EDITOR_COMMAND_SCHEMA_GUIDE },
          { role: "user", content: userMessage },
        ],
      }
    );
  }

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Provider HTTP ${res.status}: ${res.body.slice(0, 260)}`);
  }

  const rawText = parseProviderText(settings.provider, res.body);
  const extracted = extractJsonPlanFromText(rawText);
  if (!extracted) {
    throw new Error("Model returned an unparseable response (expected JSON plan).");
  }

  const steps: AiPlanStep[] = [];
  const warnings: string[] = [];

  extracted.steps.forEach((rawStep, idx) => {
    const checked = validateEditorCommand(rawStep.command);
    if (checked.ok) {
      steps.push({
        id: `ai_step_${idx}_${Date.now()}`,
        description: rawStep.description,
        command: checked.command,
        enabled: true,
      });
    } else {
      warnings.push(`Dropped invalid step "${rawStep.description}": ${checked.error}`);
    }
  });

  return {
    id: `ai_plan_${Date.now()}`,
    prompt: cleanPrompt,
    summary: extracted.summary,
    provider: settings.provider,
    createdAt: Date.now(),
    steps,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}
