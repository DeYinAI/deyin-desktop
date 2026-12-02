import assert from "node:assert/strict";
import { test } from "node:test";
import { isVideoModel, modelIsVideo } from "../src/videos.js";
import { detectVideoGenerationIntent, pickVideoModelForGeneration } from "../src/video-intent.js";
import {
  normalizeVideoMode,
  resolveVideoGenerationMode,
  videoParamsToExtra,
} from "../src/video-model-params.js";

test("isVideoModel: detects Agnes Video model ids", () => {
  assert.equal(isVideoModel("Agnes-Video-2.5-Flash"), true);
  assert.equal(isVideoModel("agnes-video-v2.0"), true);
  assert.equal(isVideoModel("GLM-5.2"), false);
});

test("isVideoModel: a family word must start an id token, so Inkling is not Kling", () => {
  // Openference's chat model contains "kling". The id-only paths (stale-cache backfill, picker label,
  // send routing) have to agree with the server's text->text declaration.
  assert.equal(isVideoModel("Inkling-2-Mini-Uncensored"), false);
  assert.equal(isVideoModel("Inkling-2-Mini-Uncensored-Free"), false);
  assert.equal(modelIsVideo("Inkling-2-Mini-Uncensored", "chat"), false);
  for (const id of ["kling-v2", "Kling-2.1", "kwai-kling-pro", "klingai/kling-v1-6", "sora-2", "veo-3"]) {
    assert.equal(isVideoModel(id), true, id);
  }
});

test("pickVideoModelForGeneration: skips a chat model whose id merely contains a family word", () => {
  const picked = pickVideoModelForGeneration([
    { id: "Inkling-2-Mini-Uncensored", name: "Inkling", kind: "chat" },
    { id: "Agnes-Video-2.5-Flash", name: "Agnes Video", kind: "video" },
  ]);
  assert.equal(picked, "Agnes-Video-2.5-Flash");
});

test("detectVideoGenerationIntent: routes video requests", () => {
  assert.ok(detectVideoGenerationIntent("Generate a video of a cat on the beach"));
  assert.equal(detectVideoGenerationIntent("How does video generation work?"), null);
});

test("pickVideoModelForGeneration: prefers dedicated video models", () => {
  const picked = pickVideoModelForGeneration([
    { id: "GLM-5.2", name: "GLM" },
    { id: "Agnes-Video-2.5-Flash", name: "Agnes Video", kind: "video" },
  ]);
  assert.equal(picked, "Agnes-Video-2.5-Flash");
});

test("pickVideoModelForGeneration: id heuristic when cache lacks kind video", () => {
  const picked = pickVideoModelForGeneration([
    { id: "GLM-5.2", name: "GLM", kind: "chat" },
    { id: "Agnes-Video-2.5-Flash", name: "Agnes Video", kind: "chat" },
  ]);
  assert.equal(picked, "Agnes-Video-2.5-Flash");
});

test("modelIsVideo: kind or id heuristic", () => {
  assert.equal(modelIsVideo("Agnes-Video-2.5-Flash"), true);
  assert.equal(modelIsVideo("GLM-5.2", "chat"), false);
  assert.equal(modelIsVideo("custom-video-model", "video"), true);
});

test("videoParamsToExtra: always sends required mode=text by default", () => {
  const extra = videoParamsToExtra({ seconds: 5 }, { modelId: "Agnes-Video-2.5-Flash" });
  assert.equal(extra.mode, "text");
  assert.equal(extra.seconds, "5");
  assert.equal(extra.aspect_ratio, "16:9");
  assert.equal(extra.size, "720P");
});

test("videoParamsToExtra: reference mode when input images attached", () => {
  const extra = videoParamsToExtra({}, { inputImageCount: 1 });
  assert.equal(extra.mode, "reference");
});

test("normalizeVideoMode: maps legacy UI values", () => {
  assert.equal(normalizeVideoMode("ti2vid"), "reference");
  assert.equal(normalizeVideoMode("keyframes"), "keyframe");
  assert.equal(resolveVideoGenerationMode({ mode: "keyframe" }), "keyframe");
});
