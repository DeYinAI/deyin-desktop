import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, lstatSync, mkdtempSync, openSync, writeSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { toWslPath } from "@deyin/host-core";
import type { ToolContext, ToolDefinition, ToolShell } from "../types.js";
import { asOptionalNumber, asOptionalString, asString, resolvePath, truncate } from "./util.js";

const DEFAULT_TIMEOUT_S = 120;
const MAX_TIMEOUT_S = 600;
const STREAM_HEAD_CAP = 32 * 1024;
const STREAM_TAIL_CAP = 64 * 1024;
/** Max wait for leaked grandchild pipes to close after the direct child exits. */
const PIPE_DRAIN_GRACE_MS = 2_000;

/** A working directory that lives inside a WSL2 distro. */
export interface WslLocation {
  /** The distro to run in, e.g. "Ubuntu-22.04". */
  distro: string;
  /** POSIX path inside the distro, e.g. "/home/user/project". */
  linuxPath: string;
}

/**
 * Detect a WSL2 UNC working directory. When a Windows-hosted app opens a folder
 * that lives inside a WSL2 distro, the native folder picker returns a
 * `\\wsl$\<distro>\…` (older Windows) or `\\wsl.localhost\<distro>\…` (Win11)
 * path. Recognizing it lets the agent run commands in that same distro — the
 * WSL2 userland the integrated terminal uses — instead of Windows cmd.exe.
 * Returns null for native Windows (`C:\…`) and POSIX paths.
 */
export function parseWslPath(cwd: string): WslLocation | null {
  const match = /^[\\/]{2}wsl(?:\$|\.localhost)[\\/]+([^\\/]+)(?:[\\/]+([\s\S]*))?$/i.exec(cwd);
  if (!match) return null;
  const rest = (match[2] ?? "").replace(/[\\/]+/g, "/").replace(/\/+$/, "");
  return { distro: match[1]!, linuxPath: `/${rest}` };
}

/** Single-quote a value for safe interpolation into a POSIX shell command. */
function shQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Single-quote a value for safe interpolation into a PowerShell command. */
function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function exeExists(filePath: string): boolean {
  if (existsSync(filePath)) return true;
  try {
    lstatSync(filePath);
    return true;
  } catch {
    return false;
  }
}

/** First matching executable on PATH, or null. */
function findOnPath(exe: string): string | null {
  const isWin = platform() === "win32";
  const sep = isWin ? ";" : ":";
  const pathVal = process.env.PATH ?? (isWin ? process.env.Path : undefined) ?? "";
  for (const rawDir of pathVal.split(sep)) {
    const dir = rawDir.trim().replace(/^"+|"+$/g, "");
    if (!dir) continue;
    const candidate = join(dir, exe);
    if (exeExists(candidate)) return candidate;
  }
  return null;
}

/** Kill a process tree without blocking the event loop. */
function killProcessTree(pid: number | undefined, posix: boolean, fallbackKill: () => void): void {
  if (pid && posix) {
    try {
      process.kill(-pid, "SIGKILL");
      return;
    } catch {
      // group already gone or not a leader; fall back to the child itself
    }
  } else if (pid && !posix) {
    try {
      const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.unref?.();
      killer.on("error", () => {
        try {
          fallbackKill();
        } catch {
          // already exited
        }
      });
      return;
    } catch {
      // taskkill failed to spawn; fall back to the child itself
    }
  }
  try {
    fallbackKill();
  } catch {
    // already exited
  }
}

/** Bounded output stream collector: keeps head + tail in RAM and spills overflow to a 0600 temp file. */
class BoundedOutputCollector {
  private head = "";
  private tail = "";
  private totalChars = 0;
  private spilled = false;
  private spillPath: string | null = null;
  private spillFd: number | null = null;

  constructor(
    private readonly headCap = STREAM_HEAD_CAP,
    private readonly tailCap = STREAM_TAIL_CAP,
  ) {}

  append(chunk: string): void {
    if (!chunk) return;
    this.totalChars += chunk.length;
    if (!this.spilled) {
      if (this.head.length + chunk.length <= this.headCap) {
        this.head += chunk;
        return;
      }
      const room = this.headCap - this.head.length;
      if (room > 0) this.head += chunk.slice(0, room);
      const overflow = chunk.slice(Math.max(0, room));
      if (this.tail.length + overflow.length <= this.tailCap) {
        this.tail += overflow;
        return;
      }
      this.startSpill();
      this.writeSpill(this.head);
      this.writeSpill(this.tail);
      this.writeSpill(overflow);
      this.tail = (this.tail + overflow).slice(-this.tailCap);
      return;
    }
    this.writeSpill(chunk);
    this.tail = (this.tail + chunk).slice(-this.tailCap);
  }

  finish(): string {
    if (this.spillFd !== null) {
      try {
        closeSync(this.spillFd);
      } catch {
        // ignore close error
      }
      this.spillFd = null;
    }
    if (!this.spilled) return this.head + this.tail;
    const omitted = Math.max(0, this.totalChars - this.head.length - this.tail.length);
    const note = this.spillPath
      ? `\n... [${omitted} characters omitted; full output saved to ${this.spillPath}] ...\n`
      : `\n... [${omitted} characters omitted] ...\n`;
    return `${this.head}${note}${this.tail}`;
  }

  private startSpill(): void {
    this.spilled = true;
    try {
      const dir = mkdtempSync(join(tmpdir(), "deyin-bash-"));
      const file = join(dir, "output.log");
      this.spillFd = openSync(file, "wx", 0o600);
      this.spillPath = file;
    } catch {
      this.spillFd = null;
      this.spillPath = null;
    }
  }

  private writeSpill(text: string): void {
    if (this.spillFd === null || !text) return;
    try {
      writeSync(this.spillFd, text, undefined, "utf8");
    } catch {
      try {
        closeSync(this.spillFd);
      } catch {
        // ignore
      }
      this.spillFd = null;
    }
  }
}

function mergeWslEnv(existing: string | undefined, names: readonly string[]): string {
  const parts = (existing ?? "").split(":").filter(Boolean);
  const seen = new Set(parts.map((p) => p.split("/")[0]?.toUpperCase()));
  for (const name of names) {
    if (!seen.has(name.toUpperCase())) {
      parts.push(name);
      seen.add(name.toUpperCase());
    }
  }
  return parts.join(":");
}

let cachedPowerShell: string | undefined;

/**
 * Shell bootstrap that ensures Node from NVM and user binaries are in PATH
 * for non-login bash invocations (WSL and POSIX), avoiding stale system Node shims.
 */
const BASH_NVM_BOOTSTRAP =
  'if [ -d "$HOME/.nvm/versions/node" ]; then ' +
  '_deyin_node="$(command ls -d "$HOME"/.nvm/versions/node/* 2>/dev/null | tail -n 1)/bin"; ' +
  '[ -d "$_deyin_node" ] && export PATH="$_deyin_node:$PATH"; ' +
  'unset _deyin_node; ' +
  'fi; ' +
  '[ -d "$HOME/.local/bin" ] && export PATH="$HOME/.local/bin:$PATH"; ' +
  '[ -d "$HOME/bin" ] && export PATH="$HOME/bin:$PATH";';

/**
 * The Windows shell for agent commands: PowerShell 7 (`pwsh.exe`) when it is on
 * PATH — it supports `&&`/`||` and modern piping — otherwise Windows PowerShell
 * (`powershell.exe`, always present). Resolved once and cached.
 */
function windowsPowerShell(): string {
  if (cachedPowerShell === undefined) {
    const pwsh = findOnPath("pwsh.exe");
    if (pwsh) {
      cachedPowerShell = pwsh;
    } else {
      const powershell = findOnPath("powershell.exe");
      cachedPowerShell = powershell ?? (platform() === "win32" ? "powershell.exe" : "bash");
    }
  }
  return cachedPowerShell;
}

/**
 * Human label for the shell the bash tool will run commands through, shown in
 * the system prompt so the model uses the right syntax. Reflects WSL2 routing
 * when the cwd lives inside a distro (`\\wsl$\<distro>\…`), PowerShell on native
 * Windows, and bash on POSIX.
 */
export function effectiveShell(cwd?: string): string {
  if (platform() === "win32") {
    const wsl = cwd ? parseWslPath(cwd) : null;
    if (wsl) return `wsl.exe -d ${wsl.distro} (bash)`;
    return windowsPowerShell();
  }
  return existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh";
}

/**
 * True when the resolved Windows shell is PowerShell 7+ (`pwsh`), which parses
 * `&&` and `||`. Windows PowerShell 5.1 does NOT — telling the model to chain
 * with `&&` there produces a parse error on every attempt, and the model then
 * retries the same shape, which is a direct and entirely avoidable contributor
 * to the tool-call count.
 */
function resolvedShellSupportsChaining(): boolean {
  const shell = windowsPowerShell();
  return /(^|[\\/])pwsh(\.exe)?$/i.test(shell);
}

/**
 * Steer the model toward the cross-platform built-in tools instead of shell
 * utilities. This matters most on Windows, where `grep`/`cat`/`ls`/`find`/`sed`
 * are absent or behave differently — but it saves calls everywhere, because the
 * dedicated tools return structured, bounded output.
 */
const BASH_TOOL_STEER =
  " Use it for builds, tests, git, and package managers. To search, read, list, or edit files, prefer the" +
  " dedicated tools (grep, read, ls, glob, edit) over shell grep/cat/ls/find/sed — they behave identically" +
  " on every OS and their output is bounded. Working directory and environment persist across calls in the" +
  " same chat. Interactive commands block until they finish or time out — prefer non-interactive flags.";

/**
 * Tool description matched to the shell that will actually run the command.
 *
 * Branching on `platform() === "win32"` alone is not enough: native Windows may
 * resolve to pwsh 7 or to Windows PowerShell 5.1, and those disagree on the one
 * piece of syntax the model reaches for most (`&&`). The description is stable
 * for the life of the machine, so spelling out the real idioms costs nothing in
 * cache terms and removes a whole class of guaranteed-failing calls.
 */
function bashToolDescription(): string {
  if (platform() !== "win32") {
    return (
      "Run a shell command in the workspace via a persistent bash session (when the host provides one) " +
      "or a one-shot bash spawn otherwise, and return its combined output." +
      BASH_TOOL_STEER +
      " Combine related checks with && in one call when order matters, rather than spending a turn on each."
    );
  }

  // The description is a module-level constant shared by every session, so the
  // per-workspace WSL case cannot be resolved here — the Environment section of
  // the system prompt names the actual shell via effectiveShell(cwd). Say so,
  // rather than asserting PowerShell and being wrong inside a distro.
  const pwsh7 = resolvedShellSupportsChaining();
  const chaining = pwsh7
    ? "'&&' and '||' chain conditionally; ';' runs both regardless."
    : "'&&' and '||' are NOT parsed by this shell and are a syntax error. Use ';' to run both regardless, or 'if ($?) { ... }' to chain conditionally.";
  return (
    `Run a shell command in the workspace and return its combined output. Commands run under ${pwsh7 ? "PowerShell 7 (pwsh)" : "Windows PowerShell 5.1"}, unless the Environment section names a WSL distro — write for the shell you are given:\n` +
    `  - chaining: ${chaining}\n` +
    "  - redirection and variables: $null not /dev/null; $env:VAR not $VAR; '2>$null' discards stderr.\n" +
    "  - file commands: Get-ChildItem (ls), Get-Content (cat), Remove-Item -Recurse -Force (rm -rf), Copy-Item (cp), Select-String (grep).\n" +
    "  - no head/tail/which/touch: use Select-Object -First/-Last N, (Get-Command x).Source, New-Item.\n" +
    "  - multi-line text to a native exe (e.g. git commit -m): use a single-quoted here-string @'...'@ with the closing '@ at column 0.\n" +
    "If the Environment section of your instructions names a WSL distro as the shell, ignore all of the above " +
    "and write ordinary bash with Unix paths. " +
 "Shell rules: bash is the default here — '&&' chains conditionally; never substitute ';' for it. " +
    BASH_TOOL_STEER
  );
}

interface ShellInvocation {
  file: string;
  args: string[];
  /** cwd to spawn from; undefined inherits the parent (WSL: `\\wsl$` UNC paths
   *  are not valid CreateProcess cwds, so we cd inside the distro instead). */
  spawnCwd?: string;
  /** Extra env merged over process.env for this invocation. */
  env?: Record<string, string>;
}

/** The environment a command starts with: the process's, non-interactive defaults, the shell's own additions, then the run's changes (`null` removes). */
function spawnEnvironment(shellEnv: Record<string, string> | undefined, runEnv: Readonly<Record<string, string | null>> | undefined): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DEYIN_AGENT: "1",
    PAGER: "cat",
    GIT_PAGER: "cat",
    LESS: "-FRX",
    ...shellEnv,
  };
  for (const [name, value] of Object.entries(runEnv ?? {})) {
    if (value === null) delete env[name];
    else env[name] = value;
  }
  return env;
}

export interface VirtualEnvInfo {
  rootDir: string;
  binDir: string;
}

/**
 * Discovers a local Python virtual environment (.venv, venv, env) in the workspace
 * and returns its root directory and executable bin/Scripts directory.
 * For WSL UNC workspaces on Windows, probes the POSIX layout and returns Linux paths.
 */
export function resolveVirtualEnv(cwd: string): VirtualEnvInfo | null {
  if (!cwd) return null;
  const candidates = [".venv", "venv", "env", ".env"];
  const wsl = parseWslPath(cwd);
  const isWin = platform() === "win32" && !wsl;
  const binSubdir = isWin ? "Scripts" : "bin";
  const pythonExe = isWin ? "python.exe" : "python";

  for (const name of candidates) {
    const venvRoot = join(cwd, name);
    const binDir = join(venvRoot, binSubdir);
    const exe = join(binDir, pythonExe);
    const pyvenv = join(venvRoot, "pyvenv.cfg");
    if (existsSync(exe) || (existsSync(pyvenv) && existsSync(binDir))) {
      if (wsl) {
        return { rootDir: toWslPath(venvRoot), binDir: toWslPath(binDir) };
      }
      return { rootDir: venvRoot, binDir };
    }
  }
  return null;
}

function shellFor(command: string, cwd: string): ShellInvocation {
  const wsl = platform() === "win32" ? parseWslPath(cwd) : null;
  const venv = resolveVirtualEnv(cwd);
  const pathSep = platform() === "win32" ? ";" : ":";
  const extraEnv: Record<string, string> = {};
  if (venv && !wsl) {
    extraEnv.VIRTUAL_ENV = venv.rootDir;
    const existingPath = process.env.PATH ?? process.env.Path ?? "";
    extraEnv.PATH = `${venv.binDir}${pathSep}${existingPath}`;
    if (platform() === "win32" && process.env.Path !== undefined) {
      extraEnv.Path = extraEnv.PATH;
    }
  }

  if (platform() === "win32") {
    // A project inside WSL2 (a \\wsl$ path) runs in its distro, matching the
    // integrated terminal; a native Windows path runs in PowerShell.
    if (wsl) {
      const venvPrefix = venv
        ? `export VIRTUAL_ENV=${shQuote(venv.rootDir)} PATH=${shQuote(venv.binDir)}:"$PATH"; `
        : "";
      const script = `${BASH_NVM_BOOTSTRAP} ${venvPrefix}cd ${shQuote(wsl.linuxPath)} && ${command}`;
      return {
        file: "wsl.exe",
        args: ["-d", wsl.distro, "bash", "-c", script],
        // Share the agent marker and non-interactive pager defaults into the distro.
        env: {
          WSLENV: mergeWslEnv(process.env.WSLENV, ["DEYIN_AGENT", "PAGER", "GIT_PAGER", "LESS"]),
        },
      };
    }
    return {
      file: windowsPowerShell(),
      args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command],
      spawnCwd: cwd,
      env: extraEnv,
    };
  }
  // Always POSIX sh/bash for tool commands: the user's login shell may be fish/nushell
  // whose syntax differs from what models emit.
  const bash = existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh";
  const script = `${BASH_NVM_BOOTSTRAP} ${command}`;
  return { file: bash, args: ["-c", script], spawnCwd: cwd, env: extraEnv };
}

export interface ShellExecutionResult {
  output: string;
  exitCode: number | null;
}

export async function executeShellCommand(
  command: string,
  cwd: string,
  options?: {
    timeoutS?: number;
    signal?: AbortSignal;
    shell?: ToolShell;
    onData?: (delta: string) => void;
    /** Extra environment for this command, over the process environment and the project's virtual environment. */
    env?: Readonly<Record<string, string | null>>;
  },
): Promise<ShellExecutionResult> {
  const timeoutS = Math.min(options?.timeoutS ?? DEFAULT_TIMEOUT_S, MAX_TIMEOUT_S);
  if (options?.shell) {
    try {
      let cmdToRun = command;
      const venv = resolveVirtualEnv(cwd);
      if (venv && !command.includes("VIRTUAL_ENV") && !command.includes("activate")) {
        const isPwsh = platform() === "win32" && !parseWslPath(cwd);
        if (isPwsh) {
          cmdToRun = `$env:VIRTUAL_ENV=${psQuote(venv.rootDir)}; $env:PATH=${psQuote(venv.binDir)}+';'+$env:PATH; ${command}`;
        } else {
          cmdToRun = `export VIRTUAL_ENV=${shQuote(venv.rootDir)} PATH=${shQuote(venv.binDir)}:"$PATH"; ${command}`;
        }
      }
      const result = await options.shell.run(cmdToRun, {
        cwd,
        timeoutS,
        signal: options.signal,
        onData: options.onData,
        ...(options.env ? { env: options.env } : {}),
      });
      return { output: truncate(result.output), exitCode: result.exitCode };
    } catch (err) {
      if (!isShellUnavailable(err)) {
        const msg = err instanceof Error ? err.message : String(err);
        return { output: `ERROR: shell command failed: ${msg}`, exitCode: 1 };
      }
    }
  }
  return runCommandDetailed(command, cwd, timeoutS, options?.signal, options?.onData, options?.env);
}

async function runCommandDetailed(
  command: string,
  cwd: string,
  timeoutS: number,
  signal?: AbortSignal,
  onData?: (delta: string) => void,
  runEnv?: Readonly<Record<string, string | null>>,
): Promise<ShellExecutionResult> {
  const { file, args, spawnCwd, env: extraEnv } = shellFor(command, cwd);
  const posix = platform() !== "win32";
  return new Promise((resolvePromise) => {
    // detached on POSIX gives the shell its own process group, so timeouts and
    // cancellation kill the whole tree (e.g. a dev server the command started),
    // not just the shell itself. DEYIN_AGENT=1 lets dotfiles detect agent shells
    // (skip heavy prompts/banners), mirroring Cursor's CURSOR_AGENT.
    const child = spawn(file, args, {
      cwd: spawnCwd,
      env: spawnEnvironment(extraEnv, runEnv),
      windowsHide: true,
      detached: posix,
    });
    const stdout = new BoundedOutputCollector();
    const stderr = new BoundedOutputCollector(16 * 1024, 16 * 1024);
    const outDecoder = new TextDecoder("utf-8");
    const errDecoder = new TextDecoder("utf-8");
    let timedOut = false;
    let cancelled = false;
    let drainTimer: NodeJS.Timeout | null = null;

    const killTree = (): void => {
      killProcessTree(child.pid, posix, () => child.kill("SIGKILL"));
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeoutS * 1000);

    const onAbort = (): void => {
      cancelled = true;
      killTree();
    };
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (d: Buffer) => {
      const text = outDecoder.decode(d, { stream: true });
      if (!text) return;
      stdout.append(text);
      onData?.(text);
    });
    child.stderr.on("data", (d: Buffer) => {
      const text = errDecoder.decode(d, { stream: true });
      if (!text) return;
      stderr.append(text);
      onData?.(text);
    });

    let resolved = false;
    const finalize = (exitCode: number | null, err?: Error) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timer);
      if (drainTimer) clearTimeout(drainTimer);
      signal?.removeEventListener("abort", onAbort);
      const outTail = outDecoder.decode();
      if (outTail) {
        stdout.append(outTail);
        onData?.(outTail);
      }
      const errTail = errDecoder.decode();
      if (errTail) {
        stderr.append(errTail);
        onData?.(errTail);
      }
      let out = truncate(stdout.finish());
      const errText = stderr.finish();
      if (errText.trim().length > 0) out += `${out ? "\n" : ""}[stderr]\n${truncate(errText, 10_000)}`;
      if (timedOut) out += `\n(command timed out after ${timeoutS}s and was killed)`;
      else if (cancelled) out += "\n(command cancelled by the user)";
      else if (err) out += `\n(spawn error: ${err.message})`;
      else if (exitCode !== null && exitCode !== 0) out += `\n(exit code ${exitCode})`;
      resolvePromise({ output: out || "(no output)", exitCode: exitCode ?? (err || timedOut || cancelled ? 1 : 0) });
    };

    // Bound pipe drain after the direct child exits so a detached grandchild holding
    // stdout/stderr open cannot hang the bash tool indefinitely.
    child.on("exit", (code) => {
      if (resolved || drainTimer) return;
      drainTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finalize(code);
      }, PIPE_DRAIN_GRACE_MS);
      drainTimer.unref?.();
    });
    child.on("error", (err) => finalize(null, err));
    child.on("close", (code) => finalize(code));
  });
}

function runBackgroundCommand(
  command: string,
  cwd: string,
  timeoutS: number,
  runEnv?: Readonly<Record<string, string | null>>,
): Promise<{ output: string; exitCode: number | null }> {
  const { file, args, spawnCwd, env: extraEnv } = shellFor(command, cwd);
  const posix = platform() !== "win32";
  return new Promise((resolve) => {
    let resolved = false;
    let timedOut = false;
    let timer: NodeJS.Timeout | null = null;
    let drainTimer: NodeJS.Timeout | null = null;
    let child;
    try {
      child = spawn(file, args, {
        cwd: spawnCwd,
        env: spawnEnvironment(extraEnv, runEnv),
        windowsHide: true,
        detached: posix,
      });
    } catch (err) {
      resolve({ output: `spawn error: ${err instanceof Error ? err.message : String(err)}`, exitCode: null });
      return;
    }

    const killTree = (): void => {
      killProcessTree(child.pid, posix, () => child.kill("SIGKILL"));
    };

    if (timeoutS > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        killTree();
      }, timeoutS * 1000);
    }

    const stdout = new BoundedOutputCollector();
    const stderr = new BoundedOutputCollector(16 * 1024, 16 * 1024);
    const outDecoder = new TextDecoder("utf-8");
    const errDecoder = new TextDecoder("utf-8");
    child.stdout.on("data", (d: Buffer) => stdout.append(outDecoder.decode(d, { stream: true })));
    child.stderr.on("data", (d: Buffer) => stderr.append(errDecoder.decode(d, { stream: true })));

    const finalize = (code: number | null, err?: Error): void => {
      if (resolved) return;
      resolved = true;
      if (timer) clearTimeout(timer);
      if (drainTimer) clearTimeout(drainTimer);

      try {
        const remOut = child.stdout.read();
        if (remOut) stdout.append(typeof remOut === "string" ? remOut : outDecoder.decode(remOut, { stream: true }));
      } catch { /* nothing more could be read from stdout */ }
      try {
        const remErr = child.stderr.read();
        if (remErr) stderr.append(typeof remErr === "string" ? remErr : errDecoder.decode(remErr, { stream: true }));
      } catch { /* nothing more could be read from stderr */ }
      const outTail = outDecoder.decode();
      if (outTail) stdout.append(outTail);
      const errTail = errDecoder.decode();
      if (errTail) stderr.append(errTail);

      if (err) {
        resolve({ output: `spawn error: ${err.message}`, exitCode: null });
        return;
      }
      let out = truncate(stdout.finish());
      const errText = stderr.finish();
      if (errText.trim().length > 0) out += `${out ? "\n" : ""}[stderr]\n${truncate(errText, 10_000)}`;
      if (timedOut) out += `${out ? "\n" : ""}(command timed out after ${timeoutS}s and was killed)`;
      resolve({ output: out || "(no output)", exitCode: timedOut ? 124 : code });
    };

    child.on("exit", (code) => {
      if (resolved || drainTimer) return;
      drainTimer = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finalize(code);
      }, PIPE_DRAIN_GRACE_MS);
      drainTimer.unref?.();
    });
    child.on("error", (err) => finalize(null, err));
    child.on("close", (code) => finalize(code));
  });
}

export const bashTool: ToolDefinition = {
  name: "bash",
  description: bashToolDescription(),
  tier: "execute",
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "The shell command to execute." },
      cwd: { type: "string", description: "Working directory (defaults to the workspace root)." },
      timeout_seconds: {
        type: "number",
        description: `Kill the command after this many seconds (default ${DEFAULT_TIMEOUT_S}, max ${MAX_TIMEOUT_S}).`,
      },
      block_until_ms: {
        type: "number",
        description:
          "Milliseconds to wait before returning. Set to 0 to run in the background and return a task_id for the await tool.",
      },
    },
    required: ["command"],
  },
  summarize: (args) => String(args.command ?? "").split("\n")[0]?.slice(0, 120) ?? "",
  meta: (args, ctx) => ({
    cwd: asOptionalString(args.cwd) ? resolvePath(ctx.cwd, String(args.cwd)) : ctx.cwd,
  }),
  async execute(args, ctx: ToolContext): Promise<string> {
    const command = asString(args.command, "command");
    const cwd = asOptionalString(args.cwd) ? resolvePath(ctx.cwd, String(args.cwd)) : ctx.cwd;
    const timeoutS = Math.min(asOptionalNumber(args.timeout_seconds) ?? DEFAULT_TIMEOUT_S, MAX_TIMEOUT_S);
    const blockUntilMs = asOptionalNumber(args.block_until_ms);
    if (blockUntilMs === 0) {
      if (!ctx.registerBackgroundTask) {
        return "ERROR: background bash tasks are not supported in this environment.";
      }
      const taskId = randomUUID();
      const promise = runBackgroundCommand(command, cwd, timeoutS, ctx.env);
      ctx.registerBackgroundTask(taskId, promise);
      return `Background task started.\ntask_id: ${taskId}\nUse the await tool to poll for completion.`;
    }

    const result = await executeShellCommand(command, cwd, {
      timeoutS,
      signal: ctx.signal,
      shell: ctx.shell,
      onData: ctx.onOutput,
      ...(ctx.env ? { env: ctx.env } : {}),
    });
    return result.output;
  },
};

function isShellUnavailable(err: unknown): boolean {
  if (err && typeof err === "object") {
    const name = (err as { name?: string }).name;
    const code = (err as { code?: string }).code;
    if (name === "ShellUnavailableError") return true;
    if (code === "SHELL_UNAVAILABLE") return true;
  }
  return false;
}
