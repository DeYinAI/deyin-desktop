import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  AgentShell,
  agentShellAvailable,
  BoundedCapture,
  buildPowerShellBeginCommand,
  buildPowerShellMarkerSetup,
  mergeWslEnv,
  StreamSanitizer,
  wrapCommandWithEnv,
} from "../src/host/agent-shell.js";

const isPosix = process.platform !== "win32";

async function withShell(
  fn: (shell: AgentShell, cwd: string) => Promise<void>,
): Promise<void> {
  const available = await agentShellAvailable();
  if (!available) {
    // node-pty not built in this environment — skip without failing CI.
    return;
  }
  const cwd = mkdtempSync(join(tmpdir(), "deyin-agent-shell-"));
  const chunks: string[] = [];
  const shell = new AgentShell({
    cwd,
    events: {
      onData: (_id, data) => {
        chunks.push(data);
      },
      onExit: () => undefined,
    },
  });
  try {
    await shell.ensureStarted();
    await fn(shell, cwd);
  } finally {
    shell.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
}

test(
  "runs a command and reports exit codes; strips OSC markers from output",
  { skip: !isPosix },
  async () => {
    await withShell(async (shell) => {
      const ok = await shell.run("echo hello-agent", { timeoutS: 10 });
      assert.ok(ok.output.includes("hello-agent"), `got: ${ok.output}`);
      assert.equal(ok.exitCode, 0);
      assert.ok(!ok.output.includes("6969"), "OSC markers must be stripped");

      // Use a subshell so `exit` does not kill the persistent agent shell.
      const fail = await shell.run("echo boom >&2; (exit 3)", { timeoutS: 10 });
      assert.ok(fail.output.includes("boom"), `got: ${fail.output}`);
      assert.equal(fail.exitCode, 3);
      assert.ok(fail.output.includes("(exit code 3)"));
    });
  },
);

test("cwd persists across calls via cd", { skip: !isPosix }, async () => {
  await withShell(async (shell, cwd) => {
    const sub = join(cwd, "nested");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(sub);

    const first = await shell.run("pwd", { timeoutS: 10 });
    assert.ok(first.output.includes(cwd), `expected cwd in ${first.output}`);

    const moved = await shell.run("pwd", { cwd: sub, timeoutS: 10 });
    assert.ok(moved.output.includes("nested"), `expected nested cwd, got: ${moved.output}`);

    // Subsequent call without cwd keeps the new directory.
    const stayed = await shell.run("pwd", { timeoutS: 10 });
    assert.ok(stayed.output.includes("nested"), `expected persistence, got: ${stayed.output}`);
  });
});

test("streams onData chunks while running", { skip: !isPosix }, async () => {
  await withShell(async (shell) => {
    const deltas: string[] = [];
    const result = await shell.run("printf 'a'; sleep 0.2; printf 'b'", {
      timeoutS: 10,
      onData: (d) => deltas.push(d),
    });
    assert.ok(result.output.includes("a") && result.output.includes("b"));
    assert.ok(deltas.length > 0, "expected live onData callbacks");
    assert.ok(!deltas.join("").includes("\x1b]6969"), "deltas must be marker-stripped");
  });
});

test("timeout interrupts and may recycle the shell", { skip: !isPosix }, async () => {
  await withShell(async (shell) => {
    const result = await shell.run("sleep 30", { timeoutS: 1 });
    assert.ok(result.output.includes("timed out"), `got: ${result.output}`);

    // Shell should still accept a follow-up command (possibly after recycle).
    const next = await shell.run("echo recovered", { timeoutS: 10 });
    assert.ok(next.output.includes("recovered"), `got: ${next.output}`);
  });
});

test("timeout and abort together still recover for the next run", { skip: !isPosix }, async () => {
  await withShell(async (shell) => {
    const ac = new AbortController();
    const pending = shell.run("sleep 30", { timeoutS: 1, signal: ac.signal });
    // Fire cancel while the timeout path is also armed — only one interrupt may recycle.
    setTimeout(() => ac.abort(), 200);
    const result = await pending;
    assert.ok(
      result.output.includes("timed out") || result.output.includes("cancelled"),
      `got: ${result.output}`,
    );

    const next = await shell.run("echo recovered", { timeoutS: 10 });
    assert.ok(next.output.includes("recovered"), `got: ${next.output}`);
  });
});

test("dispose during a running command settles and rejects further runs", { skip: !isPosix }, async () => {
  const available = await agentShellAvailable();
  if (!available) return;
  const cwd = mkdtempSync(join(tmpdir(), "deyin-agent-shell-"));
  const exits: number[] = [];
  const shell = new AgentShell({
    cwd,
    events: {
      onData: () => undefined,
      onExit: (_id, code) => {
        exits.push(code);
      },
    },
  });
  try {
    await shell.ensureStarted();
    const pending = shell.run("sleep 30", { timeoutS: 10 });
    await new Promise((r) => setTimeout(r, 100));
    shell.dispose();
    const result = await Promise.race([
      pending,
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error("run did not settle after dispose")), 5_000)),
    ]);
    assert.equal(result.exitCode, null);
    assert.ok(exits.length >= 1, "dispose should emit a real termExit");
    await assert.rejects(() => shell.run("echo should-fail", { timeoutS: 5 }), /disposed/);
  } finally {
    shell.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("scrollback ring buffer is non-empty after commands", { skip: !isPosix }, async () => {
  await withShell(async (shell) => {
    await shell.run("echo scrollback-test", { timeoutS: 10 });
    assert.ok(shell.getScrollback().length > 0);
  });
});

test("dispose reaps the shell's whole process group", { skip: !isPosix }, async () => {
  const available = await agentShellAvailable();
  if (!available) return;
  const cwd = mkdtempSync(join(tmpdir(), "deyin-agent-shell-"));
  const shell = new AgentShell({
    cwd,
    events: { onData: () => undefined, onExit: () => undefined },
  });
  const groupAlive = (pid: number): boolean => {
    try {
      process.kill(-pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  try {
    await shell.ensureStarted();
    const pid = shell.pid;
    assert.ok(pid !== null && pid > 0, "a started shell must expose its pid");

    // A foreground command outlives the shell's SIGHUP: orphaned, it keeps the
    // pty slave open, so the master handle would keep the host process alive.
    const pending = shell.run("sleep 300", { timeoutS: 30 });
    await new Promise((r) => setTimeout(r, 300));
    shell.dispose();
    await pending.catch(() => undefined);

    const deadline = Date.now() + 5_000;
    while (groupAlive(pid!) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(groupAlive(pid!), false, "the shell's process group must be gone after dispose");
  } finally {
    shell.dispose();
    rmSync(cwd, { recursive: true, force: true });
  }
});

test("AgentShell applies scoped env overrides without leaking them across calls", { skip: !isPosix }, async () => {
  await withShell(async (shell) => {
    const withEnv = await shell.run('printf "%s|%s" "$DEYIN_SCOPED_KEY" "${DEYIN_SCOPED_DEL-unset}"', {
      timeoutS: 10,
      env: { DEYIN_SCOPED_KEY: "secret-val", DEYIN_SCOPED_DEL: null },
    });
    assert.equal(withEnv.exitCode, 0);
    assert.ok(withEnv.output.includes("secret-val|unset"), `got: ${withEnv.output}`);

    const after = await shell.run('printf "%s" "${DEYIN_SCOPED_KEY-gone}"', { timeoutS: 10 });
    assert.equal(after.exitCode, 0);
    assert.ok(after.output.includes("gone"), `scoped env leaked: ${after.output}`);
  });
});

test("AgentShell sets non-interactive pager defaults", { skip: !isPosix }, async () => {
  await withShell(async (shell) => {
    const res = await shell.run('printf "%s|%s" "$PAGER" "$GIT_PAGER"', { timeoutS: 10 });
    assert.equal(res.exitCode, 0);
    assert.ok(res.output.includes("cat|cat"), `got: ${res.output}`);
  });
});

test("StreamSanitizer cleanly strips CSI, OSC, and charset escapes split across chunk boundaries", () => {
  const s = new StreamSanitizer();
  const chunks = [
    "hello \x1b",
    "[38;5;",
    "196mred\x1b[0m",
    " \x1b]0;win",
    "dow title\x07done",
    "\x1b(",
    "B!",
  ];
  const out = chunks.map((c) => s.push(c)).join("") + s.flush();
  assert.equal(out, "hello red done!");
});

test("BoundedCapture bounds memory and spills oversized output to a 0600 file", () => {
  const cap = new BoundedCapture();
  const big = "A".repeat(40_000) + "MIDDLE".repeat(12_000) + "TAIL_ERROR_LINE";
  cap.append(big);
  const out = cap.finish();
  assert.ok(out.startsWith("AAAA"));
  assert.ok(out.endsWith("TAIL_ERROR_LINE"));
  const spillMatch = /full output saved to ([^\]]+)\]/.exec(out);
  assert.ok(spillMatch, `expected spill path in: ${out.slice(31_900, 32_300)}`);
  const spillPath = spillMatch![1]!;
  try {
    assert.equal(existsSync(spillPath), true);
    assert.equal(readFileSync(spillPath, "utf8"), big);
  } finally {
    rmSync(dirname(spillPath), { recursive: true, force: true });
  }
});

test("mergeWslEnv merges Windows WSLENV names without duplicates", () => {
  assert.equal(mergeWslEnv(undefined, ["DEYIN_AGENT", "PAGER"]), "DEYIN_AGENT:PAGER");
  assert.equal(
    mergeWslEnv("PATH/l:deyin_agent:FOO/u", ["DEYIN_AGENT", "PAGER", "GIT_PAGER", "LESS"]),
    "PATH/l:deyin_agent:FOO/u:PAGER:GIT_PAGER:LESS",
  );
});

test("wrapCommandWithEnv safely quotes bash and PowerShell overrides and skips invalid keys", () => {
  const bashWrapped = wrapCommandWithEnv("echo $TOK", "bash", {
    TOK: "a'b",
    DROP_ME: null,
    "BAD-KEY": "ignored",
  });
  assert.ok(bashWrapped.includes("export TOK='a'\\''b'"));
  assert.ok(bashWrapped.includes("unset DROP_ME"));
  assert.ok(!bashWrapped.includes("BAD-KEY"));

  const psWrapped = wrapCommandWithEnv("Write-Output $env:TOK", "powershell", {
    TOK: "it's",
    DROP_ME: null,
  });
  assert.ok(psWrapped.includes("$env:TOK='it''s'"));
  assert.ok(psWrapped.includes("Remove-Item -Path 'Env:DROP_ME'"));
  assert.ok(psWrapped.includes("finally {"));
});

test("PowerShell marker scripts use [char]27/[char]7 (PS 5.1+ compatible) and never raw ESC or PS7-only backtick-e", () => {
  const setup = buildPowerShellMarkerSetup();
  assert.ok(setup.includes("$([char]27)]6969;e;$code$([char]7)"));
  assert.ok(!setup.includes("`e"), "must not use PS7-only `e escape");
  assert.ok(!setup.includes("\x1b"), "must not embed literal ESC in echoed source");

  const begin = buildPowerShellBeginCommand("Get-Location");
  assert.ok(begin.includes("$([char]27)]6969;b$([char]7)"));
  assert.ok(!begin.includes("\x1b"), "echoed command text must never contain literal BEGIN_MARKER");
});
