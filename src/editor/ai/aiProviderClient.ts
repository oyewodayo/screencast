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
  type AiDirectorPlan,
  type AiDirectorSettings,
  type AiPlanStep,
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
