import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bashTool, executeShellCommand, parseWslPath, resolveVirtualEnv } from "../src/tools/bash.js";
import { resolvePath, resolvePathInWorkspace } from "../src/tools/util.js";
import type { ToolContext } from "../src/types.js";

const ctx = (): ToolContext => ({ cwd: process.cwd(), todos: [] });

const isPosix = process.platform !== "win32";

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

test("parseWslPath routes WSL2 project dirs to their distro (any platform)", () => {
  assert.deepEqual(parseWslPath("\\\\wsl$\\Ubuntu\\home\\user\\proj"), {
    distro: "Ubuntu",
    linuxPath: "/home/user/proj",
  });
  // Win11 UNC form, hyphenated distro, and a trailing separator.
  assert.deepEqual(parseWslPath("\\\\wsl.localhost\\Ubuntu-22.04\\srv\\www\\"), {
    distro: "Ubuntu-22.04",
    linuxPath: "/srv/www",
  });
  // Distro root (no sub-path) resolves to "/".
  assert.deepEqual(parseWslPath("\\\\wsl$\\Debian"), { distro: "Debian", linuxPath: "/" });
  // Forward-slash variant is tolerated.
  assert.deepEqual(parseWslPath("//wsl$/Ubuntu/home/x"), { distro: "Ubuntu", linuxPath: "/home/x" });
  assert.deepEqual(parseWslPath("//wsl.localhost/Ubuntu-22.04/home/user/proj"), {
    distro: "Ubuntu-22.04",
    linuxPath: "/home/user/proj",
  });
  // Native Windows and POSIX paths are not WSL.
  assert.equal(parseWslPath("C:\\Users\\User\\proj"), null);
  assert.equal(parseWslPath("/home/user/proj"), null);
});

test("resolvePath and resolvePathInWorkspace handle WSL UNC workspaces", () => {
  const unc = "\\\\wsl.localhost\\Ubuntu-22.04\\home\\user\\proj";
  // Relative subpath
  assert.equal(resolvePath(unc, "src/index.ts"), `${unc}\\src\\index.ts`);
  assert.equal(resolvePathInWorkspace(unc, "src/index.ts"), `${unc}\\src\\index.ts`);

  // Distro-local POSIX path matching workspace root
  assert.equal(resolvePath(unc, "/home/user/proj/src/index.ts"), `${unc}\\src\\index.ts`);
  assert.equal(resolvePathInWorkspace(unc, "/home/user/proj/src/index.ts"), `${unc}\\src\\index.ts`);

  // Forward-slash UNC workspace root
  const fwdUnc = "//wsl.localhost/Ubuntu-22.04/home/user/proj";
  assert.equal(resolvePath(fwdUnc, "/home/user/proj/src/index.ts"), `${fwdUnc}/src/index.ts`);
  assert.equal(resolvePathInWorkspace(fwdUnc, "/home/user/proj/src/index.ts"), `${fwdUnc}/src/index.ts`);

  // Escaping path rejected by resolvePathInWorkspace
  assert.throws(
    () => resolvePathInWorkspace(unc, "/etc/passwd"),
    /Path escapes workspace/,
  );
  assert.throws(
    () => resolvePathInWorkspace(unc, "/home/otheruser/secrets"),
    /Path escapes workspace/,
  );
});

test("resolvePath and resolvePathInWorkspace handle cross-boundary /mnt/ Windows paths", () => {
  const winRoot = "C:\\Users\\User\\proj";
  assert.equal(resolvePath(winRoot, "/mnt/c/Users/User/proj/src/index.ts"), `${winRoot}\\src\\index.ts`);
  assert.equal(resolvePathInWorkspace(winRoot, "/mnt/c/Users/User/proj/src/index.ts"), `${winRoot}\\src\\index.ts`);
});

test("meta resolves the working directory the same way execute does", () => {
  const root = ctx();
  // No cwd arg: the workspace root.
  assert.equal(bashTool.meta?.({}, root)?.cwd, root.cwd);
  // Relative and absolute cwd args resolve against the workspace root.
  assert.equal(bashTool.meta?.({ cwd: "packages/ui" }, root)?.cwd, resolvePath(root.cwd, "packages/ui"));
  assert.equal(bashTool.meta?.({ cwd: "/tmp/build" }, root)?.cwd, resolvePath(root.cwd, "/tmp/build"));
});

test("runs a command and reports non-zero exit codes", { skip: !isPosix }, async () => {
  const ok = await bashTool.execute({ command: "echo hello" }, ctx());
  assert.ok(ok.includes("hello"));
  assert.ok(!ok.includes("exit code"));

  const fail = await bashTool.execute({ command: "echo boom >&2; exit 3" }, ctx());
  assert.ok(fail.includes("boom"));
  assert.ok(fail.includes("(exit code 3)"));
});

test("timeout kills the whole process group, not just the shell", { skip: !isPosix }, async () => {
  // The shell starts a background sleep (grandchild) and then blocks on `wait`.
  // Killing only the shell would orphan the sleep; the group kill must get it too.
  const result = await bashTool.execute(
    { command: "sleep 30 & echo CHILD:$!; wait", timeout_seconds: 1 },
    ctx(),
  );
  assert.ok(result.includes("timed out"), `expected timeout note, got: ${result}`);

  const match = result.match(/CHILD:(\d+)/);
  assert.ok(match, `expected the grandchild pid in output, got: ${result}`);
  const grandchild = Number(match![1]);

  // SIGKILL delivery to the group is immediate; allow a short grace for reaping.
  let alive = processAlive(grandchild);
  for (let i = 0; i < 20 && alive; i++) {
    await sleep(100);
    alive = processAlive(grandchild);
  }
  assert.equal(alive, false, `grandchild sleep (pid ${grandchild}) survived the group kill`);
});

test("abort cancels the command and kills its tree", { skip: !isPosix }, async () => {
  const controller = new AbortController();
  const pending = bashTool.execute(
    { command: "sleep 30 & echo CHILD:$!; wait" },
    { ...ctx(), signal: controller.signal },
  );
  await sleep(300);
  controller.abort();
  const result = await pending;
  assert.ok(result.includes("cancelled"), `expected cancellation note, got: ${result}`);

  const match = result.match(/CHILD:(\d+)/);
  assert.ok(match, `expected the grandchild pid in output, got: ${result}`);
  let alive = processAlive(Number(match![1]));
  for (let i = 0; i < 20 && alive; i++) {
    await sleep(100);
    alive = processAlive(Number(match![1]));
  }
  assert.equal(alive, false, "grandchild survived the abort kill");
});

test("block_until_ms=0 registers a background task and returns task_id", { skip: !isPosix }, async () => {
  const tasks = new Map<string, Promise<{ output: string; exitCode: number | null }>>();
  const toolCtx: ToolContext = {
    ...ctx(),
    registerBackgroundTask: (taskId, promise) => {
      tasks.set(taskId, promise);
    },
  };
  const result = await bashTool.execute({ command: "echo bg-ok", block_until_ms: 0 }, toolCtx);
  assert.match(result, /task_id: /);
  const taskId = result.match(/task_id: ([^\n]+)/)?.[1];
  assert.ok(taskId);
  const promise = tasks.get(taskId!);
  assert.ok(promise);
  // The child is spawned detached and unref'd (background tasks must not hold the
  // app open), so under parallel-suite load the event loop can drain before the
  // close event is delivered. Bound the wait instead of awaiting it bare.
  const output = await Promise.race([
    promise!.then((o) => o),
    sleep(10_000).then(() => {
      throw new Error("background task did not resolve within 10s");
    }),
  ]);
  assert.ok(output.output.includes("bg-ok"));
});

test("block_until_ms=0 honors timeout_seconds and kills background process", { skip: !isPosix }, async () => {
  const tasks = new Map<string, Promise<{ output: string; exitCode: number | null }>>();
  const toolCtx: ToolContext = {
    ...ctx(),
    registerBackgroundTask: (taskId, promise) => {
      tasks.set(taskId, promise);
    },
  };
  const result = await bashTool.execute({ command: "sleep 30", block_until_ms: 0, timeout_seconds: 1 }, toolCtx);
  const taskId = result.match(/task_id: ([^\n]+)/)?.[1];
  assert.ok(taskId);
  const promise = tasks.get(taskId!);
  assert.ok(promise);
  const output = await Promise.race([
    promise!,
    sleep(5_000).then(() => {
      throw new Error("background timeout failed to trigger within 5s");
    }),
  ]);
  assert.ok(output.output.includes("timed out"), `expected timeout note, got: ${output.output}`);
  assert.equal(output.exitCode, 124);
});

test("executeShellCommand runs one-shot command and returns output with exit code", async () => {
  const res = await executeShellCommand("echo 'deyin-shell-test'", process.cwd());
  assert.equal(res.exitCode, 0);
  assert.ok(res.output.includes("deyin-shell-test"));

  const failRes = await executeShellCommand("exit 42", process.cwd());
  assert.equal(failRes.exitCode, 42);

  const chunks: string[] = [];
  const streamRes = await executeShellCommand("echo 'stream-chunk'", process.cwd(), {
    onData: (delta) => chunks.push(delta),
  });
  assert.equal(streamRes.exitCode, 0);
  assert.ok(chunks.join("").includes("stream-chunk"));
});

test("resolveVirtualEnv discovers local Python venv directories and bin paths", () => {
  const dir = mkdtempSync(join(tmpdir(), "deyin-venv-"));
  try {
    const venvDir = join(dir, ".venv");
    const binSubdir = process.platform === "win32" ? "Scripts" : "bin";
    const pyExe = process.platform === "win32" ? "python.exe" : "python";
    mkdirSync(join(venvDir, binSubdir), { recursive: true });
    writeFileSync(join(venvDir, binSubdir, pyExe), "#!/bin/sh\n");

    const venv = resolveVirtualEnv(dir);
    assert.ok(venv);
    assert.equal(venv.rootDir, venvDir);
    assert.equal(venv.binDir, join(venvDir, binSubdir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ToolContext.env reaches the shell command, in the foreground and in the background, and wins over the process environment", { skip: !isPosix }, async () => {
  process.env.DEYIN_TEST_TOKEN = "from-process";
  try {
    const env = { DEYIN_TEST_TOKEN: "from-run", DEYIN_TEST_OTHER: "extra" };
    const direct = await executeShellCommand('printf "%s|%s" "$DEYIN_TEST_TOKEN" "$DEYIN_TEST_OTHER"', process.cwd(), { env });
    assert.equal(direct.output, "from-run|extra");
    const plain = await executeShellCommand('printf "%s" "$DEYIN_TEST_TOKEN"', process.cwd());
    assert.equal(plain.output, "from-process", "a run without env sees only the process environment");

    const background = new Map<string, Promise<{ output: string; exitCode: number | null }>>();
    const context: ToolContext = { ...ctx(), env, registerBackgroundTask: (id, promise) => void background.set(id, promise) };
    const foreground = await bashTool.execute({ command: 'printf "%s" "$DEYIN_TEST_OTHER"' }, context);
    assert.equal(foreground, "extra");
    const started = await bashTool.execute({ command: 'printf "%s" "$DEYIN_TEST_OTHER"', block_until_ms: 0 }, context);
    const taskId = /task_id: (\S+)/.exec(started)?.[1];
    assert.ok(taskId);
    assert.equal((await background.get(taskId))?.output, "extra");
  } finally {
    delete process.env.DEYIN_TEST_TOKEN;
  }
});

test("a null in ToolContext.env removes the variable from the command, and a later value in the same map sets it", { skip: !isPosix }, async () => {
  process.env.DEYIN_TEST_SECRET = "host-secret";
  process.env.DEYIN_TEST_KEPT = "kept";
  try {
    const removed = await executeShellCommand('printf "%s|%s" "${DEYIN_TEST_SECRET-unset}" "$DEYIN_TEST_KEPT"', process.cwd(), { env: { DEYIN_TEST_SECRET: null } });
    assert.equal(removed.output, "unset|kept");
    const replaced = await executeShellCommand('printf "%s" "${DEYIN_TEST_SECRET-unset}"', process.cwd(), { env: { DEYIN_TEST_SECRET: "agent" } });
    assert.equal(replaced.output, "agent");
  } finally {
    delete process.env.DEYIN_TEST_SECRET;
    delete process.env.DEYIN_TEST_KEPT;
  }
});

test("executeShellCommand forwards env to persistent ToolShell", async () => {
  let receivedEnv: Readonly<Record<string, string | null>> | undefined;
  const mockShell = {
    async run(_command: string, opts: { env?: Readonly<Record<string, string | null>> }) {
      receivedEnv = opts.env;
      return { output: "ok", exitCode: 0 };
    },
  };
  const res = await executeShellCommand("echo hi", process.cwd(), {
    shell: mockShell,
    env: { MY_TOKEN: "abc", REMOVED_KEY: null },
  });
  assert.equal(res.exitCode, 0);
  assert.deepEqual(receivedEnv, { MY_TOKEN: "abc", REMOVED_KEY: null });
});

test("resolvePath collapses relative .. segments on WSL UNC and Windows paths", () => {
  const unc = "\\\\wsl.localhost\\Ubuntu-22.04\\home\\user\\proj";
  assert.equal(resolvePath(unc, "../other/file.ts"), "\\\\wsl.localhost\\Ubuntu-22.04\\home\\user\\other\\file.ts");
  assert.equal(resolvePath("C:\\Users\\User\\proj", "..\\sibling\\a.txt"), "C:\\Users\\User\\sibling\\a.txt");
});

test("one-shot bash returns promptly even if a backgrounded child inherits stdout", { skip: !isPosix }, async () => {
  const start = Date.now();
  const res = await executeShellCommand("sleep 20 & echo fast-done", process.cwd(), { timeoutS: 15 });
  const elapsed = Date.now() - start;
  assert.ok(res.output.includes("fast-done"), `got: ${res.output}`);
  assert.ok(elapsed < 8_000, `expected prompt completion via pipe-drain grace, took ${elapsed}ms`);
});
