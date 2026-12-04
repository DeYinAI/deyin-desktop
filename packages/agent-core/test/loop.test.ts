import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { normalizeMaxSteps, runAgent, type RunSummary } from "../src/loop.js";
import { PermissionEngine } from "../src/permissions.js";
import { createBuiltinRegistry } from "../src/tools/index.js";
import type { AgentMessage } from "../src/types.js";
import { startMockOpenAI, textResponse, toolCallResponse, multiToolCallResponse } from "./helpers/mock-openai.js";

function baseMessages(): AgentMessage[] {
  return [
    { role: "system", content: "You are a test agent." },
    { role: "user", content: "what does hello.txt say?" },
  ];
}

test("executes tool calls and feeds results back until the model stops", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "deyin-loop-"));
  writeFileSync(join(cwd, "hello.txt"), "hi from the file");
  const server = await startMockOpenAI((i) =>
    i === 0 ? toolCallResponse("call_1", "read", { path: "hello.txt" }) : textResponse("The file says hi."),
  );

  try {
    const messages = baseMessages();
    const result = await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "test-token",
      model: "test-model",
      messages,
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine(),
      resolvePermission: async () => "deny",
      cwd,
    });

    assert.equal(result.reason, "completed");
    assert.equal(result.finalText, "The file says hi.");
    assert.equal(result.steps, 2);
    assert.equal(result.usage.totalTokens, 15); // only the final text response reports usage

    // Transcript: system, user, assistant(toolCalls), tool result, assistant(text).
    assert.deepEqual(
      messages.map((m) => m.role),
      ["system", "user", "assistant", "tool", "assistant"],
    );
    const toolMsg = messages[3]!;
    assert.equal(toolMsg.role, "tool");
    if (toolMsg.role === "tool") {
      assert.equal(toolMsg.toolCallId, "call_1");
      assert.ok(toolMsg.content.includes("hi from the file"));
    }

    // The second request must carry the tool result in wire format.
    const second = server.requests[1]!;
    const wire = second.messages as { role: string; tool_call_id?: string; content?: string | null }[];
    const wireTool = wire.find((m) => m.role === "tool");
    assert.equal(wireTool?.tool_call_id, "call_1");
    assert.ok(wireTool?.content?.includes("hi from the file"));
    const wireAssistant = wire.find((m) => m.role === "assistant") as { tool_calls?: unknown[]; content: string | null };
    assert.equal(wireAssistant.content, null);
    assert.equal(wireAssistant.tool_calls?.length, 1);
    assert.ok(Array.isArray(second.tools), "tools must be declared on every request");
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("denied tools report back to the model without executing", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "deyin-deny-"));
  const server = await startMockOpenAI((i) =>
    i === 0 ? toolCallResponse("call_9", "bash", { command: "rm -rf /" }) : textResponse("Understood."),
  );

  try {
    const messages = baseMessages();
    const asked: string[] = [];
    const result = await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "test-token",
      model: "test-model",
      messages,
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine(), // bash tier=execute -> ask
      resolvePermission: async (req) => {
        asked.push(`${req.toolName}:${req.summary}`);
        return "deny";
      },
      cwd,
    });

    assert.equal(result.reason, "completed");
    assert.deepEqual(asked, ["bash:rm -rf /"]);
    const toolMsg = messages.find((m) => m.role === "tool");
    assert.ok(toolMsg && toolMsg.role === "tool" && toolMsg.content.startsWith("Denied:"));
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("stops at the step cap when the model keeps calling tools", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "deyin-cap-"));
  const server = await startMockOpenAI((i) => toolCallResponse(`call_${i}`, "ls", {}));

  try {
    const result = await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "test-token",
      model: "test-model",
      messages: baseMessages(),
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine(),
      resolvePermission: async () => "allow",
      cwd,
      maxSteps: 3,
    });
    assert.equal(result.reason, "max-steps");
    assert.equal(result.steps, 3);
    assert.equal(server.requests.length, 3);
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("null maxSteps runs unlimited until the model stops", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "deyin-unlimited-"));
  // 5 tool-call rounds, then a final text answer: beyond the old default cap.
  const server = await startMockOpenAI((i) =>
    i < 5 ? toolCallResponse(`call_${i}`, "ls", {}) : textResponse("all done"),
  );

  try {
    const result = await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "test-token",
      model: "test-model",
      messages: baseMessages(),
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine(),
      resolvePermission: async () => "allow",
      cwd,
      maxSteps: null,
    });

    assert.equal(result.reason, "completed");
    assert.equal(result.steps, 6);
    assert.equal(server.requests.length, 6);
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("normalizeMaxSteps maps cap overrides", () => {
  assert.equal(normalizeMaxSteps(undefined), 40); // built-in default
  assert.equal(normalizeMaxSteps(null), Number.POSITIVE_INFINITY); // unlimited
  assert.equal(normalizeMaxSteps(0), Number.POSITIVE_INFINITY);
  assert.equal(normalizeMaxSteps(-5), Number.POSITIVE_INFINITY);
  assert.equal(normalizeMaxSteps(Number.NaN), Number.POSITIVE_INFINITY);
  assert.equal(normalizeMaxSteps(Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY);
  assert.equal(normalizeMaxSteps(12.9), 12); // fractional caps floor to a whole step
  assert.equal(normalizeMaxSteps(75), 75);
});

test("unknown tools produce an error result instead of crashing", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "deyin-unknown-"));
  const server = await startMockOpenAI((i) =>
    i === 0 ? toolCallResponse("call_x", "not_a_tool", {}) : textResponse("ok"),
  );
  try {
    const messages = baseMessages();
    const result = await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "t",
      model: "m",
      messages,
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine(),
      resolvePermission: async () => "allow",
      cwd,
    });
    assert.equal(result.reason, "completed");
    const toolMsg = messages.find((m) => m.role === "tool");
    assert.ok(toolMsg && toolMsg.role === "tool" && toolMsg.content.startsWith("ERROR: unknown tool"));
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("repairs an exact repeated registered tool name", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "deyin-repeated-tool-"));
  const server = await startMockOpenAI((i) =>
    i === 0 ? toolCallResponse("call_repeated", "bashbash", { command: "printf repaired" }) : textResponse("ok"),
  );
  try {
    const messages = baseMessages();
    const started: string[] = [];
    const result = await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "t",
      model: "m",
      messages,
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine(),
      resolvePermission: async () => "allow",
      cwd,
      onEvent: (event) => {
        if (event.type === "tool-start") started.push(event.call.name);
      },
    });
    assert.equal(result.reason, "completed");
    const toolMsg = messages.find((m) => m.role === "tool");
    assert.ok(toolMsg && toolMsg.role === "tool" && toolMsg.content.includes("repaired"));
    assert.deepEqual(started, ["bash"]);
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("executes multiple tool calls from one step concurrently and preserves result order", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "deyin-parallel-"));
  writeFileSync(join(cwd, "a.txt"), "alpha");
  writeFileSync(join(cwd, "b.txt"), "beta");
  const server = await startMockOpenAI((i) =>
    i === 0
      ? multiToolCallResponse([
          { id: "c0", name: "read", args: { path: "a.txt" } },
          { id: "c1", name: "read", args: { path: "b.txt" } },
        ])
      : textResponse("both files read"),
  );

  try {
    const messages = baseMessages();
    const starts: string[] = [];
    const ends: string[] = [];
    const result = await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "test-token",
      model: "test-model",
      messages,
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine(),
      resolvePermission: async () => "allow",
      cwd,
      onEvent: (event) => {
        if (event.type === "tool-start") starts.push(event.call.id);
        if (event.type === "tool-end") ends.push(event.call.id);
      },
    });

    assert.equal(result.reason, "completed");
    assert.equal(result.steps, 2);
    assert.equal(server.requests.length, 2);

    const toolMsgs = messages.filter((m) => m.role === "tool");
    assert.equal(toolMsgs.length, 2);
    const first = toolMsgs[0];
    const second = toolMsgs[1];
    assert.ok(first && first.role === "tool");
    assert.ok(second && second.role === "tool");
    assert.equal(first.toolCallId, "c0");
    assert.equal(second.toolCallId, "c1");
    assert.ok(first.content.includes("alpha"));
    assert.ok(second.content.includes("beta"));
    assert.deepEqual(starts, ["c0", "c1"]);
    assert.ok(ends.includes("c0") && ends.includes("c1"));
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("lookupToolCache short-circuits tool execution and emits fromCache", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "deyin-loop-cache-"));
  writeFileSync(join(cwd, "hello.txt"), "should not be read");
  const server = await startMockOpenAI((i) =>
    i === 0 ? toolCallResponse("call_cache", "read", { path: "hello.txt" }) : textResponse("From cache."),
  );
  const lookupCalls: string[] = [];
  const storeCalls: string[] = [];
  const toolEnds: { fromCache?: boolean; result: string }[] = [];

  try {
    const messages = baseMessages();
    const result = await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "test-token",
      model: "test-model",
      messages,
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine(),
      resolvePermission: async () => "allow",
      cwd,
      lookupToolCache: async (call) => {
        lookupCalls.push(call.name);
        return "cached file body";
      },
      storeToolCache: async (call) => {
        storeCalls.push(call.name);
      },
      onEvent: (event) => {
        if (event.type === "tool-end") toolEnds.push({ fromCache: event.fromCache, result: event.result });
      },
    });

    assert.equal(result.reason, "completed");
    assert.deepEqual(lookupCalls, ["read"]);
    assert.deepEqual(storeCalls, [], "store must not run on cache hit");
    assert.equal(toolEnds.length, 1);
    assert.equal(toolEnds[0]?.fromCache, true);
    assert.equal(toolEnds[0]?.result, "cached file body");
    const toolMsg = messages.find((m) => m.role === "tool");
    assert.ok(toolMsg && toolMsg.role === "tool");
    assert.equal(toolMsg.content, "cached file body");
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("same-step edits to one file run exclusively instead of racing", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "deyin-serial-edit-"));
  writeFileSync(join(cwd, "a.txt"), "one two");
  const server = await startMockOpenAI((i) =>
    i === 0
      ? multiToolCallResponse([
          { id: "e0", name: "edit", args: { path: "a.txt", old_string: "one", new_string: "1" } },
          { id: "e1", name: "edit", args: { path: "a.txt", old_string: "two", new_string: "2" } },
        ])
      : textResponse("edited"),
  );

  try {
    const messages = baseMessages();
    const active: string[] = [];
    let maxOverlap = 0;
    const result = await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "test-token",
      model: "test-model",
      messages,
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine(),
      resolvePermission: async () => "allow",
      cwd,
      onEvent: (event) => {
        if (event.type === "tool-start") {
          active.push(event.call.id);
          maxOverlap = Math.max(maxOverlap, active.length);
        }
        if (event.type === "tool-end") active.splice(active.indexOf(event.call.id), 1);
      },
    });

    assert.equal(result.reason, "completed");
    // Never two mutations in flight at once — the second edit reads the file as
    // the first one left it.
    assert.equal(maxOverlap, 1);
    assert.equal(readFileSync(join(cwd, "a.txt"), "utf8"), "1 2");
    const toolMsgs = messages.filter((m) => m.role === "tool");
    assert.deepEqual(
      toolMsgs.map((m) => (m.role === "tool" ? m.toolCallId : "")),
      ["e0", "e1"],
    );
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("the request prefix grows append-only when context stays under pressure", async () => {
  // The property both Anthropic and DeepSeek actually cache on: every request's
  // message array is a strict prefix-extension of the previous one. The old
  // loop compacted on every step, rewriting the middle of the transcript and
  // invalidating the provider's cached prefix each time round.
  const cwd = mkdtempSync(join(tmpdir(), "deyin-prefix-"));
  writeFileSync(join(cwd, "hello.txt"), "hi from the file");
  const server = await startMockOpenAI((i) =>
    i < 5 ? toolCallResponse(`call_${i}`, "read", { path: "hello.txt" }) : textResponse("done"),
  );

  try {
    const messages = baseMessages();
    const compactions: string[] = [];
    await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "test-token",
      model: "test-model",
      contextLength: 200_000,
      messages,
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine(),
      resolvePermission: async () => "deny",
      cwd,
      onEvent: (event) => {
        if (event.type === "compaction") compactions.push(event.kind);
      },
    });

    assert.equal(compactions.length, 0, "a small session must not compact at all");
    assert.equal(server.requests.length, 6);
    for (let i = 1; i < server.requests.length; i++) {
      const before = server.requests[i - 1]!.messages as Record<string, unknown>[];
      const after = server.requests[i]!.messages as Record<string, unknown>[];
      assert.ok(after.length > before.length, `request ${i} should have grown`);
      assert.deepEqual(
        after.slice(0, before.length),
        before,
        `request ${i} rewrote earlier messages instead of appending`,
      );
    }
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

/** The fold request is the one whose last message is the briefing instruction. */
function isFoldRequest(body: Record<string, unknown>): boolean {
  const messages = body.messages as Array<{ content?: unknown }> | undefined;
  const last = messages?.[messages.length - 1];
  return typeof last?.content === "string" && last.content.includes("Compact the preceding conversation");
}

test("folds under real pressure and keeps the new prefix stable", async () => {
  // A tiny context window plus oversized tool results forces the full ladder:
  // prune, then fold. Folds are answered with a small usable briefing (matched
  // on the request body, not the response index, so the test does not care
  // exactly when pressure crosses) and every mutation must reclaim tokens.
  const cwd = mkdtempSync(join(tmpdir(), "deyin-fold-"));
  // Distinct files, not one file read six times: identical results are elided
  // to a pointer by the run deduper, which would keep the transcript small and
  // defeat the pressure this test is built to create.
  for (let i = 0; i < 6; i++) {
    writeFileSync(join(cwd, `big${i}.txt`), `lorem ipsum dolor sit amet ${i} `.repeat(4000));
  }
  let ordinary = 0;
  const server = await startMockOpenAI((_i, body) => {
    if (isFoldRequest(body)) {
      return textResponse("## Goal\nRead the big files.\n## Pending & next step\nReport their contents.");
    }
    const idx = ordinary++;
    return idx < 6 ? toolCallResponse(`call_${idx}`, "read", { path: `big${idx}.txt` }) : textResponse("done");
  });
  // Small enough that the builtin tool schemas plus a few file reads blow past
  // FORCE_RATIO, which is what makes this exercise the fold rather than a prune.

  try {
    const messages: AgentMessage[] = [
      { role: "system", content: "You are a test agent." },
      { role: "user", content: "read big.txt repeatedly" },
    ];
    const events: { kind: string; reclaimed: number }[] = [];
    const result = await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "test-token",
      model: "test-model",
      contextLength: 4_000,
      messages,
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine(),
      resolvePermission: async () => "deny",
      cwd,
      onEvent: (event) => {
        if (event.type === "compaction") {
          events.push({ kind: event.kind, reclaimed: event.reclaimedTokens });
        }
      },
    });

    const mutations = events.filter((e) => e.kind === "prune" || e.kind === "fold");
    assert.ok(mutations.length > 0, "pressure this high must compact at least once");
    // One fold per oversized read is legitimate in a 4k window; the guard rails
    // are that each pass reclaims tokens and none is a paid failure.
    assert.ok(mutations.length <= 8, `compacted ${mutations.length} times; expected a handful, not one per step`);
    for (const m of mutations) {
      assert.ok(m.reclaimed > 0, `${m.kind} reported no reclaimed tokens`);
    }
    assert.equal(result.summary?.foldFailures ?? 0, 0, "a usable briefing means no paid fold failures");
    // The system prompt is never part of a compacted region.
    assert.equal(messages[0]?.role, "system");
    assert.equal(messages[0]?.content, "You are a test agent.");
    // The opening user turn is pinned, so the model keeps the task definition.
    assert.equal(messages[1]?.content, "read big.txt repeatedly");
    // The fold left a structured briefing behind in its place.
    assert.ok(
      messages.some((m) => m.role === "user" && m.content.includes("<compaction-summary>")),
      "a fold should leave a compaction-summary node on the surface",
    );
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a fold whose summary comes back unusable is paid for once, never twice", async () => {
  // The summarizer returns a briefing larger than the region it replaces, so
  // every fold is rejected. The receipt gate must stop the run from paying for
  // the same nothing on every later pressure check (Reasonix's stuck-input
  // receipt / failed-turn budget).
  const cwd = mkdtempSync(join(tmpdir(), "deyin-foldfail-"));
  for (let i = 0; i < 6; i++) {
    writeFileSync(join(cwd, `big${i}.txt`), `lorem ipsum dolor sit amet ${i} `.repeat(4000));
  }
  let ordinary = 0;
  const server = await startMockOpenAI((_i, body) => {
    if (isFoldRequest(body)) {
      // Far larger than any region it could replace: strictly-smaller check fails.
      return textResponse("Z".repeat(120_000));
    }
    const idx = ordinary++;
    return idx < 6 ? toolCallResponse(`call_${idx}`, "read", { path: `big${idx}.txt` }) : textResponse("done");
  });

  try {
    const messages: AgentMessage[] = [
      { role: "system", content: "You are a test agent." },
      { role: "user", content: "read big.txt repeatedly" },
    ];
    const kinds: string[] = [];
    const result = await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "test-token",
      model: "test-model",
      contextLength: 4_000,
      messages,
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine(),
      resolvePermission: async () => "deny",
      cwd,
      onEvent: (event) => {
        if (event.type === "compaction") kinds.push(event.kind);
      },
    });

    assert.ok(kinds.includes("fold-failed"), "the rejected fold must be reported");
    // One row for the whole run: gated retries must not each push an event.
    assert.equal(kinds.filter((k) => k === "fold-failed").length, 1);
    assert.equal(result.summary?.foldFailures, 1, "exactly one PAID fold failure");
    assert.ok(!kinds.includes("fold"), "no fold can succeed when every summary is oversized");
    assert.ok(
      !messages.some((m) => m.role === "user" && m.content.includes("<compaction-summary>")),
      "a rejected fold must not touch the transcript",
    );
    // 7 ordinary requests (6 reads + the final reply) + exactly one paid fold.
    assert.equal(server.requests.length, 8);
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("a run that keeps hitting the same failure is redirected instead of burning the step budget", async () => {
  // The model asks for a file that does not exist, over and over. Nothing here
  // is a permission denial, so only the storm detector can catch it.
  const cwd = mkdtempSync(join(tmpdir(), "deyin-storm-"));
  const server = await startMockOpenAI((i) =>
    i < 8 ? toolCallResponse(`call_${i}`, "read", { path: `nope-${i}.txt` }) : textResponse("giving up"),
  );

  try {
    const guards: { code: string; detail: string }[] = [];
    const messages = baseMessages();
    const result = await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "test-token",
      model: "test-model",
      messages,
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine(),
      resolvePermission: async () => "deny",
      cwd,
      onEvent: (event) => {
        if (event.type === "loop-guard") guards.push({ code: event.code, detail: event.detail });
      },
    });

    assert.ok(guards.length > 0, "repeated identical failures must trip a loop guard");
    assert.equal(guards[0]!.code, "storm");
    // The redirect reaches the model as a real turn, not just an event.
    assert.ok(
      messages.some((m) => m.role === "user" && m.content.includes("[loop guard]")),
      "the guard's redirect must be appended to the transcript",
    );
    assert.equal(result.summary?.loopGuardTrips, guards.length);
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("the run summary reports what the run actually cost", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "deyin-summary-"));
  writeFileSync(join(cwd, "hello.txt"), "hi from the file ".repeat(100));
  // Read the same file twice: the second result is byte-identical and elided.
  const server = await startMockOpenAI((i) =>
    i < 2 ? toolCallResponse(`call_${i}`, "read", { path: "hello.txt" }) : textResponse("done"),
  );

  try {
    let summary: NonNullable<Awaited<ReturnType<typeof runAgent>>["summary"]> | undefined;
    const result = await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "test-token",
      model: "test-model",
      messages: baseMessages(),
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine(),
      resolvePermission: async () => "deny",
      cwd,
      onEvent: (event) => {
        if (event.type === "run-summary") summary = event.summary;
      },
    });

    assert.ok(summary, "every run must emit a summary");
    assert.deepEqual(summary, result.summary);
    assert.equal(summary!.toolCalls, 2);
    assert.equal(summary!.callsByTool.read, 2);
    assert.equal(summary!.deniedCalls, 0);
    assert.equal(summary!.failedCalls, 0);
    assert.equal(summary!.duplicateResults, 1, "the identical second read should have been elided");
    assert.equal(summary!.steps, 3);
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("todo_read is never elided by duplicate result deduper", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "deyin-loop-todo-"));
  const longTodos = Array.from({ length: 15 }, (_, i) => ({
    id: `step-${i}`,
    content: `Perform task number ${i} with thorough verification and testing criteria`,
    status: "pending" as const,
  }));
  const server = await startMockOpenAI((i) => {
    if (i === 0) return toolCallResponse("c1", "todo_read", {});
    if (i === 1) return toolCallResponse("c2", "todo_read", {});
    return textResponse("All tasks read.");
  });

  try {
    let summary: RunSummary | undefined;
    const messages = baseMessages();
    await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "test-token",
      model: "test-model",
      messages,
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine({ skipAll: true }),
      resolvePermission: async () => "allow",
      cwd,
      toolContext: {
        todos: longTodos,
      },
      onEvent: (event) => {
        if (event.type === "run-summary") summary = event.summary;
      },
    });

    assert.equal(summary!.duplicateResults, 0, "todo_read must not be elided as a duplicate");
    const toolMessages = messages.filter((m) => m.role === "tool");
    assert.equal(toolMessages.length, 2);
    assert.ok(!toolMessages[1]!.content.includes("duplicate tool result omitted"));
    assert.ok(toolMessages[1]!.content.includes("Perform task number 0"));
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("drainPendingMessages steers running agent mid-flight", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "deyin-steer-"));
  const queued: AgentMessage[] = [];
  const server = await startMockOpenAI((i) => {
    if (i === 0) {
      // Simulate user typing a steering prompt mid-flight during step 1
      queued.push({ role: "user", content: "Hold on, please focus on src/index.ts instead!" });
      return toolCallResponse("call_0", "read", { path: "nonexistent.txt" });
    }
    return textResponse("Adjusting direction to src/index.ts as requested.");
  });

  try {
    const messages = baseMessages();
    const result = await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "test-token",
      model: "test-model",
      messages,
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine({ skipAll: true }),
      resolvePermission: async () => "allow",
      cwd,
      drainPendingMessages: () => queued.splice(0, queued.length),
    });

    assert.equal(result.reason, "completed");
    const steered = messages.find((m) => m.role === "user" && m.content.includes("focus on src/index.ts"));
    assert.ok(steered, "queued steering message must be drained into transcript");
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("diagnosticLoopback injects compiler feedback automatically after file mutations", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "deyin-diag-"));
  const server = await startMockOpenAI((i) => {
    if (i === 0) {
      return toolCallResponse("call_write", "write", { path: "app.ts", contents: "const x: number = 'bad';" });
    }
    return textResponse("Fixed the type mismatch.");
  });

  try {
    const messages = baseMessages();
    const events: any[] = [];
    const result = await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "test-token",
      model: "test-model",
      messages,
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine({ skipAll: true }),
      resolvePermission: async () => "allow",
      cwd,
      getDiagnostics: async (paths) => {
        if (paths?.some((p) => p.endsWith("app.ts"))) {
          return [
            {
              path: "app.ts",
              line: 1,
              character: 7,
              severity: "error",
              message: "Type 'string' is not assignable to type 'number'.",
              source: "typescript",
            },
          ];
        }
        return [];
      },
      onEvent: (e) => events.push(e),
    });

    assert.equal(result.reason, "completed");
    const diagEvent = events.find((e) => e.type === "evidence-gate" && e.code === "compiler_diagnostics");
    assert.ok(diagEvent, "must emit compiler_diagnostics evidence-gate event");

    const feedbackMsg = messages.find((m) => m.role === "user" && m.content.includes("[compiler/diagnostic feedback]"));
    assert.ok(feedbackMsg, "feedback message must be injected into transcript");
    assert.ok(feedbackMsg.content.includes("Type 'string' is not assignable to type 'number'"));
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("step limit warning warns model when approaching finite maxSteps", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "deyin-steplimit-"));
  const server = await startMockOpenAI((i) => {
    if (i < 2) return toolCallResponse(`call_${i}`, "read", { path: "hello.txt" });
    return textResponse("Final summary within limit.");
  });

  try {
    const messages = baseMessages();
    const result = await runAgent({
      apiBaseUrl: server.url,
      getToken: async () => "test-token",
      model: "test-model",
      messages,
      tools: createBuiltinRegistry(),
      permissions: new PermissionEngine({ skipAll: true }),
      resolvePermission: async () => "allow",
      cwd,
      maxSteps: 3,
    });

    assert.equal(result.reason, "completed");
    const warningMsg = messages.find((m) => m.role === "user" && m.content.includes("[step limit warning]"));
    assert.ok(warningMsg, "must inject step limit warning on reaching finite maxSteps");
    const finalReq = server.requests[server.requests.length - 1] as { tools?: unknown[] } | undefined;
    assert.equal(finalReq?.tools, undefined, "final step request must omit tools so the model wraps up");
  } finally {
    await server.close();
    rmSync(cwd, { recursive: true, force: true });
  }
});
