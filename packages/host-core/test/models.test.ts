import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildModelsRequest, listModels, parseCatalogResponse } from "../src/models.js";
import { parseModelReasoningMeta } from "../src/model-reasoning.js";
import { FileStorage } from "../src/storage.js";
import { ModelsCache } from "../src/stores.js";

test("listModels: text->image models are kind=image (images endpoint, not chat)", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (_input, _init) =>
    new Response(
      JSON.stringify({
        data: [
          {
            id: "SDXL Lightning",
            context_length: 8192,
            architecture: { modality: "text->image", output_modalities: ["image"], input_modalities: ["text"] },
          },
          { id: "GLM-5.2", context_length: 128000, architecture: { output_modalities: ["text"], input_modalities: ["text"] } },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    )) as typeof fetch;

  try {
    const models = await listModels({ apiBaseUrl: "https://api.example.com/v1" }, async () => "tok");
    const sdxl = models.find((m) => m.id === "SDXL Lightning");
    const glm = models.find((m) => m.id === "GLM-5.2");
    assert.equal(sdxl?.kind, "image");
    assert.equal(sdxl?.imageOutput, undefined);
    assert.equal(glm?.kind, "chat");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("parseCatalogResponse filters non-chat models, validates token counts, and accepts bare arrays", () => {
  const parsed = parseCatalogResponse([
    { id: "gpt-5", context_window: 200000, max_completion_tokens: 16384 },
    { id: "text-embedding-3-large", context_length: 8192 },
    { id: "openai/whisper-large-v3" },
    { id: "tts-1-hd" },
    { id: "bad-string-ctx", context_length: "128k", max_output_tokens: -5 },
    { id: "" },
    { notAnId: 123 },
    { id: "gpt-5", context_window: 128000 }, // duplicate skipped
  ]);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) return;
  assert.deepEqual(
    parsed.models.map((m) => m.id),
    ["gpt-5", "bad-string-ctx"],
  );
  assert.equal(parsed.models[0]?.contextLength, 200000);
  assert.equal(parsed.models[0]?.maxOutputTokens, 16384);
  assert.equal(parsed.models[1]?.contextLength, undefined);
  assert.equal(parsed.models[1]?.maxOutputTokens, undefined);

  const invalid = parseCatalogResponse({ unexpected: true });
  assert.equal(invalid.ok, false);
});

test("buildModelsRequest uses /v1/models and x-api-key for Anthropic, Bearer when authHeader=true", () => {
  const std = buildModelsRequest({ baseUrl: "https://api.anthropic.com", apiFormat: "anthropic" }, "sk-ant");
  assert.equal(std.url, "https://api.anthropic.com/v1/models");
  assert.equal(std.headers["x-api-key"], "sk-ant");
  assert.equal(std.headers["anthropic-version"], "2023-06-01");
  assert.equal(std.headers.authorization, undefined);

  const proxy = buildModelsRequest(
    { baseUrl: "https://proxy.example.com/v1", apiFormat: "anthropic", authHeader: true },
    "tok-1",
  );
  assert.equal(proxy.url, "https://proxy.example.com/v1/models");
  assert.equal(proxy.headers.authorization, "Bearer tok-1");
  assert.equal(proxy.headers["x-api-key"], undefined);
});

test("parseModelReasoningMeta recognizes OpenRouter 'reasoning' in supported_parameters", () => {
  const meta = parseModelReasoningMeta({ supported_parameters: ["temperature", "reasoning"] });
  assert.deepEqual(meta, { supportedEfforts: null });
});

test("ModelsCache preserves last healthy live catalog on transient network error", async () => {
  const dir = mkdtempSync(join(tmpdir(), "deyin-models-cache-"));
  const originalFetch = globalThis.fetch;
  try {
    const storage = new FileStorage(dir);
    let fail = false;
    globalThis.fetch = (async () => {
      if (fail) throw new Error("offline");
      return new Response(JSON.stringify({ data: [{ id: "live-model-v2", context_length: 256000 }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const cache = new ModelsCache(storage, { apiBaseUrl: "https://api.example.com/v1" }, async () => "tok");
    const first = await cache.get(true);
    assert.deepEqual(
      first.map((m) => m.id),
      ["live-model-v2"],
    );

    fail = true;
    const afterOffline = await cache.get(true);
    assert.deepEqual(
      afterOffline.map((m) => m.id),
      ["live-model-v2"],
      "transient error must not overwrite cached live catalog with DEFAULT_MODELS",
    );
    await storage.flush();
  } finally {
    globalThis.fetch = originalFetch;
    rmSync(dir, { recursive: true, force: true });
  }
});
