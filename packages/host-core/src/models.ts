import { modelImageCapability, type ImageModelMeta } from "./images.js";
import { isVideoModel } from "./videos.js";
import { parseModelReasoningMeta } from "./model-reasoning.js";
import type { ModelInfo } from "./types.js";
import { deyinUserAgent } from "./user-agent.js";

/** Id prefixes of non-conversational models (embeddings, audio/TTS/STT, rerankers, moderation). */
const NON_CHAT_ID_RE =
  /^(?:text-embedding-|embed-|embedding-|whisper-|tts-|gpt-4o-(?:mini-)?(?:transcribe|tts)|audio-|speech-|transcribe-|rerank-|moderation-|omni-moderation-|text-moderation-|bge-|gte-|e5-|m3e-|nomic-embed|mxbai-embed|all-minilm|snowflake-arctic-embed|jina-embed|voyage-)/i;

/** Catalog `type` / modality tokens for non-chat endpoints. */
const NON_CHAT_TYPE_RE = /^(?:embedding|embeddings|rerank|reranker|audio|speech|tts|stt|transcription|moderation)$/i;

/** Positive integer token count; rejects strings ("128k"), NaN, 0, and negatives. */
function positiveInt(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return undefined;
  return Math.floor(value);
}

function firstPositiveInt(entry: Record<string, unknown>, keys: readonly string[]): number | undefined {
  for (const key of keys) {
    const value = positiveInt(entry[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

function outputModalities(entry: Record<string, unknown>): string[] {
  const sources: unknown[] = [entry];
  if (entry.architecture && typeof entry.architecture === "object") sources.push(entry.architecture);
  const out: string[] = [];
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    const rec = source as Record<string, unknown>;
    for (const key of ["output_modalities", "outputModalities"] as const) {
      const raw = rec[key];
      if (!Array.isArray(raw)) continue;
      for (const item of raw) {
        if (typeof item === "string" && item.trim()) out.push(item.trim().toLowerCase());
      }
    }
  }
  return out;
}

function isNonChatEntry(id: string, entry: Record<string, unknown>): boolean {
  // Check trailing segment too for provider-prefixed ids like "openai/text-embedding-3-small".
  const leaf = id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id;
  if (NON_CHAT_ID_RE.test(id) || NON_CHAT_ID_RE.test(leaf)) return true;
  if (typeof entry.type === "string" && NON_CHAT_TYPE_RE.test(entry.type.trim())) return true;
  const outputs = outputModalities(entry);
  if (outputs.length > 0 && outputs.every((m) => NON_CHAT_TYPE_RE.test(m))) return true;
  return false;
}

/**
 * True when a model accepts image *inputs*, per EXPLICIT catalog metadata
 * only. Recognition order:
 * 1. explicit catalog `vision` flag;
 * 2. `capabilities` ("vision", "image_input");
 * 3. input-modality metadata third-party catalogs publish —
 *    `architecture.input_modalities` (OpenRouter), top-level `input_modalities`,
 *    or arrow/legacy `modality`/`modalities` declaring an image input
 *    ("text+image->text", ["text","image"]). Output-only image markers are
 * ignored so text-to-image endpoints stay non-vision.
 */
export function modelSupportsVision(
  _id: string,
  meta?: { vision?: unknown; capabilities?: unknown } & ImageModelMeta,
): boolean {
  if (meta?.vision !== undefined) return meta.vision === true || meta.vision === 1 || meta.vision === "true";
  const caps = meta?.capabilities;
  if (Array.isArray(caps)) {
    return caps.some((c) => {
      const s = String(c).toLowerCase();
      return s === "vision" || s.includes("image_input") || s.includes("image-input");
    });
  }
  if (caps && typeof caps === "object") {
    const v = (caps as Record<string, unknown>).vision;
    if (v === true || v === 1 || v === "true") return true;
  }
  if (meta && modalityInputImage(meta)) return true;
  return false;
}

function modalityInputImage(meta: ImageModelMeta): boolean {
  const sources: unknown[] = [meta];
  if (meta.architecture && typeof meta.architecture === "object") sources.push(meta.architecture);
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    const rec = source as Record<string, unknown>;
    for (const key of ["input_modalities", "inputModalities"] as const) {
      const raw = rec[key];
      if (!Array.isArray(raw)) continue;
      if (raw.some((t) => typeof t === "string" && isImageModalityToken(t))) return true;
    }
    for (const key of ["modality", "modalities"] as const) {
      const raw = rec[key];
      const entries =
        typeof raw === "string"
          ? [raw]
          : Array.isArray(raw)
            ? raw.filter((t): t is string => typeof t === "string")
            : [];
      for (const entry of entries) {
        const input = arrowModalityInput(entry);
        if (input?.some(isImageModalityToken)) return true;
      }
    }
  }
  return false;
}

function isImageModalityToken(token: string): boolean {
  const t = token.trim().toLowerCase();
  return t === "image" || t === "images" || t.startsWith("image/");
}

function arrowModalityInput(value: string): string[] | null {
  const match = /^([^-<>]*)(?:->|\u2192|=>)(.+)$/.exec(value.trim());
  if (!match) return null;
  return (match[1] ?? "")
    .split(/[+,|/]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Extract the raw model array from `{ data: [...] }`, `{ models: [...] }`, or a bare `[...]` response. */
export function extractCatalogItems(body: unknown): unknown[] | null {
  if (Array.isArray(body)) return body;
  if (!body || typeof body !== "object") return null;
  const rec = body as Record<string, unknown>;
  if (Array.isArray(rec.data)) return rec.data;
  if (Array.isArray(rec.models)) return rec.models;
  return null;
}

/** Normalize one raw `/models` entry into a `ModelInfo`, or `null` if malformed or non-conversational. */
export function normalizeCatalogEntry(raw: unknown): ModelInfo | null {
  if (!raw || typeof raw !== "object") return null;
  const entry = raw as Record<string, unknown>;
  const rawId = typeof entry.id === "string" ? entry.id : typeof entry.name === "string" ? entry.name : "";
  const id = rawId.trim();
  if (!id) return null;
  if (isNonChatEntry(id, entry)) return null;

  const meta = entry as ImageModelMeta & { vision?: unknown; capabilities?: unknown };
  const video = isVideoModel(id, meta);
  const capability = modelImageCapability(id, meta);
  const endpointOnly = capability === "endpoint";
  const reasoning = parseModelReasoningMeta(entry);
  const displayName =
    typeof entry.display_name === "string" && entry.display_name.trim()
      ? entry.display_name.trim()
      : id;

  return {
    id,
    name: displayName,
    contextLength: firstPositiveInt(entry, ["context_length", "context_window", "max_context_length"]),
    maxOutputTokens: firstPositiveInt(entry, ["max_output_tokens", "max_completion_tokens", "max_tokens"]),
    vision: video || endpointOnly ? false : modelSupportsVision(id, meta),
    kind: video ? "video" : endpointOnly ? "image" : "chat",
    ...(capability === "chat" ? { imageOutput: true } : {}),
    ...(reasoning ? { reasoning } : {}),
  };
}

/** Parse, filter, and deduplicate a `/models` JSON payload. */
export function parseCatalogResponse(body: unknown): { ok: true; models: ModelInfo[] } | { ok: false; message: string } {
  const items = extractCatalogItems(body);
  if (items === null) {
    return { ok: false, message: "Unexpected /models response format (expected a data array)." };
  }
  const seen = new Set<string>();
  const models: ModelInfo[] = [];
  for (const raw of items) {
    const model = normalizeCatalogEntry(raw);
    if (!model || seen.has(model.id)) continue;
    seen.add(model.id);
    models.push(model);
  }
  return { ok: true, models };
}

/** Build the URL and auth headers for probing a provider's `/models` endpoint. */
export function buildModelsRequest(
  provider: { baseUrl: string; apiFormat?: string; authHeader?: boolean },
  key: string | null,
): { url: string; headers: Record<string, string> } {
  const base = provider.baseUrl.replace(/\/+$/, "");
  const isAnthropic = provider.apiFormat === "anthropic" || /^https?:\/\/api\.anthropic\.com(?:\/|$)/i.test(base);
  const url = isAnthropic && !/\/v\d+$/i.test(base) ? `${base}/v1/models` : `${base}/models`;
  const headers: Record<string, string> = { "user-agent": deyinUserAgent() };
  if (isAnthropic) {
    headers["anthropic-version"] = "2023-06-01";
  }
  if (key) {
    if (isAnthropic && !provider.authHeader) {
      headers["x-api-key"] = key;
    } else {
      headers.authorization = `Bearer ${key}`;
    }
  }
  return { url, headers };
}

/** Anything that can produce a valid Openference access token (or null when signed out). */
export type TokenSource = () => Promise<string | null>;

export type LiveModelsResult =
  | { ok: true; models: ModelInfo[] }
  | { ok: false; reason: "signed_out" | "http_error" | "network_error" | "invalid_shape"; status?: number; message: string };

/**
 * Fetch the live model catalog from Openference (`GET /v1/models`), distinguishing
 * signed-out state from network/HTTP errors so caches never overwrite healthy data
 * with a hardcoded fallback.
 */
export async function fetchLiveModels(opts: { apiBaseUrl: string }, getToken: TokenSource): Promise<LiveModelsResult> {
  const token = await getToken();
  if (!token) return { ok: false, reason: "signed_out", message: "Not signed in." };

  try {
    const base = opts.apiBaseUrl.replace(/\/+$/, "");
    const res = await fetch(`${base}/models`, {
      headers: { authorization: `Bearer ${token}`, "user-agent": deyinUserAgent() },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      return { ok: false, reason: "http_error", status: res.status, message: `HTTP ${res.status}` };
    }
    const body: unknown = await res.json();
    const parsed = parseCatalogResponse(body);
    if (!parsed.ok) {
      return { ok: false, reason: "invalid_shape", message: parsed.message };
    }
    return { ok: true, models: parsed.models };
  } catch (err) {
    return {
      ok: false,
      reason: "network_error",
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Fetch the live model catalog from Openference (`GET /v1/models`), filtered by the
 * signed-in key's restrictions. Falls back to a small default set when signed out
 * or unreachable.
 */
export async function listModels(opts: { apiBaseUrl: string }, getToken: TokenSource): Promise<ModelInfo[]> {
  const result = await fetchLiveModels(opts, getToken);
  if (result.ok) return result.models.length > 0 ? result.models : DEFAULT_MODELS;
  return DEFAULT_MODELS;
}

export const DEFAULT_MODELS: ModelInfo[] = [
  { id: "deepseek-v41-flash", name: "DeepSeek V4.1 Flash" },
  { id: "glm-5.3", name: "GLM 5.3" },
  { id: "GLM-5.2", name: "GLM-5.2" },
  { id: "DeepSeek-V4-Pro", name: "DeepSeek-V4-Pro" },
  { id: "Kimi-K3", name: "Kimi K3" },
  { id: "Qwen-Max", name: "Qwen Max" },
];
