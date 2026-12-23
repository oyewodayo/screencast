// src/editor/ai/captionTranslate.ts
//
// Translates Briefcast Whisper caption lines into 12+ languages using the user's configured
// BYOK AI Director provider (Gemini, Claude, OpenAI, or Local Ollama) via Rust's CORS-free
// `editor_mcp_http_post`, preserving exact per-line timestamps and non-destructive Undo.

import { invoke } from "@tauri-apps/api/core";
import type { CaptionLine } from "../../utils/captions";
import {
  DEFAULT_BASE_URLS_BY_PROVIDER,
  DEFAULT_MODELS_BY_PROVIDER,
  type AiDirectorSettings,
} from "./aiDirectorTypes";

export const TRANSLATION_LANGUAGES = [
  { code: "Spanish", label: "Spanish (Español)" },
  { code: "French", label: "French (Français)" },
  { code: "German", label: "German (Deutsch)" },
  { code: "Portuguese", label: "Portuguese (Português)" },
  { code: "Italian", label: "Italian (Italiano)" },
  { code: "Dutch", label: "Dutch (Nederlands)" },
  { code: "Turkish", label: "Turkish (Türkçe)" },
  { code: "Arabic", label: "Arabic (العربية)" },
  { code: "Hindi", label: "Hindi (हिन्दी)" },
  { code: "Japanese", label: "Japanese (日本語)" },
  { code: "Korean", label: "Korean (한국어)" },
  { code: "Chinese (Simplified)", label: "Chinese (中文)" },
] as const;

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

function extractText(provider: AiDirectorSettings["provider"], rawBody: string): string {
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
  const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
  const msg = choices?.[0]?.message as Record<string, unknown> | undefined;
  return String(msg?.content ?? "");
}

export function parseTranslatedLines(rawText: string, expectedCount: number): string[] | null {
  const trimmed = rawText.trim();
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fence ? fence[1].trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as { lines?: unknown };
    if (!Array.isArray(parsed.lines) || parsed.lines.length !== expectedCount) return null;
    return parsed.lines.map((l) => String(l ?? "").trim());
  } catch {
    return null;
  }
}

export async function translateCaptionLines(
  lines: CaptionLine[],
  targetLanguage: string,
  settings: AiDirectorSettings
): Promise<string[]> {
  if (lines.length === 0) return [];
  if (settings.provider === "local") {
    throw new Error(
      "Caption translation needs an AI model — pick Gemini, Claude, OpenAI, DeepSeek, or Local Ollama in the Right Inspector → AI & Bus settings."
    );
  }
  if (settings.provider !== "ollama" && !settings.apiKey.trim()) {
    throw new Error(`Add your ${settings.provider} API key in AI & Bus settings first.`);
  }

  const sourceTexts = lines.map((l) => l.words.map((w) => w.text).join(" ").trim());
  const system = `You are a professional subtitle translator. Translate each caption line naturally into ${targetLanguage}, keeping each line concise so it fits cleanly on video captions. Return ONLY valid JSON: { "lines": ["...", ...] } with EXACTLY ${sourceTexts.length} items in the same order.`;
  const user = JSON.stringify({ targetLanguage, lines: sourceTexts });

  const model = settings.model.trim() || DEFAULT_MODELS_BY_PROVIDER[settings.provider];
  const baseUrl = (
    settings.baseUrl.trim() || DEFAULT_BASE_URLS_BY_PROVIDER[settings.provider]
  ).replace(/\/+$/, "");

  let res: HttpPostResult;
  if (settings.provider === "gemini") {
    const url = `${baseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(settings.apiKey.trim())}`;
    res = await postJson(
      url,
      { "Content-Type": "application/json" },
      {
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: "user", parts: [{ text: user }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.2 },
      }
    );
  } else if (settings.provider === "anthropic") {
    res = await postJson(
      `${baseUrl}/messages`,
      {
        "Content-Type": "application/json",
        "x-api-key": settings.apiKey.trim(),
        "anthropic-version": "2023-06-01",
      },
      { model, max_tokens: 4096, temperature: 0.2, system, messages: [{ role: "user", content: user }] }
    );
  } else if (settings.provider === "ollama") {
    res = await postJson(
      `${baseUrl}/api/chat`,
      { "Content-Type": "application/json" },
      {
        model,
        stream: false,
        format: "json",
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }
    );
  } else {
    res = await postJson(
      `${baseUrl}/chat/completions`,
      {
        "Content-Type": "application/json",
        Authorization: `Bearer ${settings.apiKey.trim()}`,
      },
      {
        model,
        temperature: 0.2,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      }
    );
  }

  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Translation HTTP ${res.status}: ${res.body.slice(0, 220)}`);
  }

  const rawText = extractText(settings.provider, res.body);
  const translated = parseTranslatedLines(rawText, sourceTexts.length);
  if (!translated) {
    throw new Error("Translator returned mismatched line count or invalid JSON.");
  }
  return translated;
}
