import assert from "node:assert/strict";
import { test } from "node:test";
import { streamChat, toChatCompletionsMessages } from "../src/openference.js";
import type { ChatMessage, ProviderApiFormat } from "../src/types.js";

/**
 * Plain chat sends a pasted image to the model the user picked, in whatever wire format that
 * provider speaks. These tests pin the request body for each format, because a wrong image part
 * does not fail loudly: providers accept it and answer as if the picture were not there.
 */

const PNG = { mediaType: "image/png", base64: "AAAA" };
const JPEG = { mediaType: "image/jpeg", base64: "BBBB" };

const SSE_BY_FORMAT: Record<ProviderApiFormat, string> = {
  "chat-completions": `data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n`,
  anthropic: `data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}\n\n`,
  responses: `data: {"type":"response.output_text.delta","delta":"ok"}\n\n`,
};

/** Run one `streamChat` and return the JSON body it POSTed. */
async function sentBody(
  apiFormat: ProviderApiFormat,
  messages: ChatMessage[],
): Promise<Record<string, unknown>> {
  const original = globalThis.fetch;
  let body = "";
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    body = String(init?.body ?? "");
    return new Response(SSE_BY_FORMAT[apiFormat], {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }) as typeof fetch;
  try {
    let text = "";
    for await (const delta of streamChat({
      apiBaseUrl: "https://api.example/v1",
      token: "t",
      model: "m",
      messages,
      apiFormat,
    })) {
      text += delta;
    }
    assert.equal(text, "ok");
  } finally {
    globalThis.fetch = original;
  }
  return JSON.parse(body) as Record<string, unknown>;
}

test("chat-completions: an image becomes an image_url part after the text", async () => {
  const body = await sentBody("chat-completions", [
    { role: "assistant", content: "earlier" },
    { role: "user", content: "what is this?", images: [PNG, JPEG] },
  ]);
  const messages = body.messages as Array<{ role: string; content: unknown }>;
  assert.deepEqual(messages[0], { role: "assistant", content: "earlier" });
  assert.deepEqual(messages[1], {
    role: "user",
    content: [
      { type: "text", text: "what is this?" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
      { type: "image_url", image_url: { url: "data:image/jpeg;base64,BBBB" } },
    ],
  });
});

test("chat-completions: a text-only turn is sent exactly as before, even with an empty images list", () => {
  const wire = toChatCompletionsMessages([
    { role: "system", content: "s" },
    { role: "user", content: "hi", images: [] },
  ]);
  assert.deepEqual(wire, [
    { role: "system", content: "s" },
    { role: "user", content: "hi" },
  ]);
  assert.equal(JSON.stringify(wire).includes("images"), false, "the images key never reaches a provider");
});

test("chat-completions: an image-only message sends no empty text part", () => {
  const [wire] = toChatCompletionsMessages([{ role: "user", content: "", images: [PNG] }]) as Array<{
    content: Array<{ type: string }>;
  }>;
  assert.deepEqual(
    wire!.content.map((p) => p.type),
    ["image_url"],
  );
});

test("anthropic: an image becomes a base64 image block ahead of the text", async () => {
  const body = await sentBody("anthropic", [{ role: "user", content: "what is this?", images: [PNG] }]);
  const messages = body.messages as Array<{ role: string; content: unknown }>;
  assert.deepEqual(messages, [
    {
      role: "user",
      content: [
        { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
        { type: "text", text: "what is this?" },
      ],
    },
  ]);
});

test("anthropic: an image-only message sends no empty text block (Anthropic rejects one)", async () => {
  const body = await sentBody("anthropic", [{ role: "user", content: "", images: [PNG] }]);
  assert.deepEqual(body.messages, [
    {
      role: "user",
      content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }],
    },
  ]);
});

test("anthropic: back-to-back user turns where one has an image coalesce into one block list", async () => {
  // Anthropic needs strictly alternating roles, so the two user turns merge. The text-only turn
  // must not be flattened into a string once the merged message carries an image.
  const body = await sentBody("anthropic", [
    { role: "user", content: "earlier" },
    { role: "user", content: "what is this?", images: [PNG] },
  ]);
  assert.deepEqual(body.messages, [
    {
      role: "user",
      content: [
        { type: "text", text: "earlier" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } },
        { type: "text", text: "what is this?" },
      ],
    },
  ]);
});

test("anthropic: text-only messages are still coalesced into one joined string", async () => {
  const body = await sentBody("anthropic", [
    { role: "user", content: "one" },
    { role: "user", content: "two" },
    { role: "assistant", content: "three" },
  ]);
  assert.deepEqual(body.messages, [
    { role: "user", content: "one\ntwo" },
    { role: "assistant", content: "three" },
  ]);
});

test("responses: an image-only message sends no empty input_text part", async () => {
  const body = await sentBody("responses", [{ role: "user", content: "", images: [PNG] }]);
  assert.deepEqual(body.input, [
    { role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64,AAAA" }] },
  ]);
});

test("responses: an image becomes an input_image part after the input_text", async () => {
  const body = await sentBody("responses", [
    { role: "user", content: "earlier question" },
    { role: "user", content: "what is this?", images: [PNG] },
  ]);
  assert.deepEqual(body.input, [
    { role: "user", content: "earlier question" },
    {
      role: "user",
      content: [
        { type: "input_text", text: "what is this?" },
        { type: "input_image", image_url: "data:image/png;base64,AAAA" },
      ],
    },
  ]);
});
