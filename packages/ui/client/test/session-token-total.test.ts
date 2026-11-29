import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import type { ThreadEvent } from "@deyin/contract";

if (typeof globalThis.requestAnimationFrame !== "function") {
  globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
    return setTimeout(() => cb(Date.now()), 0) as unknown as number;
  };
}

import { __testDispatch, __testResetAgentStore, agentStateStore } from "../src/hooks/useAgentState.js";
import { SessionStatusLine, formatTokensPerSecond } from "../src/components/SessionStatusLine.js";

// The loop re-emits the run's cumulative usage after every model step.
const usage = (threadId: string, totalTokens: number, completionTokens?: number) =>
  __testDispatch({ threadId, event: { type: "usage", totalTokens, ...(completionTokens === undefined ? {} : { completionTokens }) } });
const stepStart = (threadId: string, step: number) => __testDispatch({ threadId, event: { type: "step-start", step } });

/** Drives `Date.now()` so a step's duration is exact. */
function fakeClock(start = 1_000_000) {
  let now = start;
  const stub = mock.method(Date, "now", () => now);
  return {
    advance: (ms: number) => {
      now += ms;
    },
    restore: () => stub.mock.restore(),
  };
}

test("session total counts a run's tokens once, not the sum of its running totals", () => {
  __testResetAgentStore();
  const threadId = "usage-single-run";
  agentStateStore.startRun(threadId, "agent");

  usage(threadId, 100);
  usage(threadId, 250);
  usage(threadId, 600);

  assert.equal(agentStateStore.getSessionStats().sessionTotal, 600);
});

test("session total accumulates across runs", () => {
  __testResetAgentStore();
  const threadId = "usage-two-runs";

  agentStateStore.startRun(threadId, "agent");
  usage(threadId, 100);
  usage(threadId, 400);
  __testDispatch({ threadId, event: { type: "done", reason: "completed", finalText: "ok" } });

  agentStateStore.startRun(threadId, "agent");
  usage(threadId, 50);
  usage(threadId, 150);

  assert.equal(agentStateStore.getSessionStats().sessionTotal, 550);
});

test("a counter restart without a done event (stopped run) still counts the new run in full", () => {
  __testResetAgentStore();
  const threadId = "usage-restart";

  agentStateStore.startRun(threadId, "agent");
  usage(threadId, 900);
  agentStateStore.forceStop(threadId);

  agentStateStore.startRun(threadId, "agent");
  usage(threadId, 120);
  usage(threadId, 300);

  assert.equal(agentStateStore.getSessionStats().sessionTotal, 1200);
});

test("totals from concurrent threads are tracked independently", () => {
  __testResetAgentStore();
  agentStateStore.startRun("usage-a", "agent");
  agentStateStore.startRun("usage-b", "agent");

  usage("usage-a", 100);
  usage("usage-b", 40);
  usage("usage-a", 300);
  usage("usage-b", 90);

  assert.equal(agentStateStore.getSessionStats().sessionTotal, 390);
});

test("tok/s is output tokens over the time from sending a request to its stream finishing", () => {
  __testResetAgentStore();
  const clock = fakeClock();
  try {
    const threadId = "rate-basic";
    agentStateStore.startRun(threadId, "agent");

    stepStart(threadId, 1);
    clock.advance(2000);
    usage(threadId, 5_000, 100); // 100 output tokens in 2s

    const stats = agentStateStore.getSessionStats();
    assert.equal(stats.genTokens, 100);
    assert.equal(stats.genMs, 2000);
  } finally {
    clock.restore();
  }
});

test("time spent running tools between requests does not dilute tok/s", () => {
  __testResetAgentStore();
  const clock = fakeClock();
  try {
    const threadId = "rate-tools";
    agentStateStore.startRun(threadId, "agent");

    stepStart(threadId, 1);
    clock.advance(1000);
    usage(threadId, 4_000, 50);

    clock.advance(60_000); // a slow bash command; the model is idle

    stepStart(threadId, 2);
    clock.advance(1000);
    usage(threadId, 8_500, 150); // running total: this request made 100 more

    const stats = agentStateStore.getSessionStats();
    assert.equal(stats.genTokens, 150, "each request counts only the tokens it produced, not the running total");
    assert.equal(stats.genMs, 2000, "only the two requests' own time counts");
  } finally {
    clock.restore();
  }
});

test("a usage event with no output-token count adds no rate sample but still counts toward the total", () => {
  __testResetAgentStore();
  const clock = fakeClock();
  try {
    const threadId = "rate-missing";
    agentStateStore.startRun(threadId, "agent");

    stepStart(threadId, 1);
    clock.advance(1500);
    usage(threadId, 700);

    const stats = agentStateStore.getSessionStats();
    assert.equal(stats.sessionTotal, 700);
    assert.equal(stats.genTokens, 0);
    assert.equal(stats.genMs, 0);
  } finally {
    clock.restore();
  }
});

test("a usage event outside any request (reviewer, resend) adds no time", () => {
  __testResetAgentStore();
  const clock = fakeClock();
  try {
    const threadId = "rate-orphan";
    agentStateStore.startRun(threadId, "agent");

    stepStart(threadId, 1);
    clock.advance(1000);
    usage(threadId, 1_000, 40);
    clock.advance(5000);
    usage(threadId, 1_200, 40); // no step-start since the last usage: nothing generated

    const stats = agentStateStore.getSessionStats();
    assert.equal(stats.genTokens, 40);
    assert.equal(stats.genMs, 1000);
  } finally {
    clock.restore();
  }
});

test("formatTokensPerSecond stays hidden until there is a real sample, then rounds sensibly", () => {
  assert.equal(formatTokensPerSecond(undefined, undefined), null);
  assert.equal(formatTokensPerSecond(0, 5000), null);
  assert.equal(formatTokensPerSecond(500, 400), null, "under a second of generation is noise");
  assert.equal(formatTokensPerSecond(80, 2000), "40 tok/s");
  assert.equal(formatTokensPerSecond(1234, 10_000), "123 tok/s");
  assert.equal(formatTokensPerSecond(25, 5000), "5.0 tok/s", "slow rates keep a decimal");
});

test("the status line shows tok/s between the token count and the cache rate", () => {
  const events = [{ kind: "user", text: "hi" }] as ThreadEvent[];
  const html = renderToStaticMarkup(
    createElement(SessionStatusLine, {
      events,
      tokenStats: { sessionTotal: 12_345, genTokens: 600, genMs: 10_000 },
      cacheHitRate: 0.9,
    }),
  );
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.match(text, /12K tok .*60 tok\/s .*Cache hit 90%/);
});

test("the status line omits tok/s when no generation was measured", () => {
  const events = [{ kind: "user", text: "hi" }] as ThreadEvent[];
  const html = renderToStaticMarkup(createElement(SessionStatusLine, { events, tokenStats: { sessionTotal: 900 } }));
  assert.match(html, /900 tok/);
  assert.doesNotMatch(html, /tok\/s/);
});
