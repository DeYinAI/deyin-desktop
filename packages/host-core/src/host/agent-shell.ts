import { randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdtempSync, openSync, writeSync } from "node:fs";
import { platform, tmpdir } from "node:os";
import { join } from "node:path";
import { detectEnv, findPwsh, resolveShellInfo } from "./env.js";
import type { TerminalEvents } from "./pty.js";
import { preferWslShellForCwd, toWslPath, windowsSpawnCwd, wslLaunchArgs, wslUncDistro } from "./wsl-path.js";

interface IPty {
  /** Session-leader pid of the spawned shell; also its process-group id. */
  readonly pid: number;
  onData(cb: (data: string) => void): void;
  onExit(cb: (e: { exitCode: number }) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

interface PtyModule {
  spawn(file: string, args: string[], opts: Record<string, unknown>): IPty;
}

/** Thrown when the persistent PTY cannot be created (no node-pty, no bash on POSIX). */
export class ShellUnavailableError extends Error {
  readonly code = "SHELL_UNAVAILABLE" as const;
  constructor(message = "Agent shell unavailable") {
    super(message);
    this.name = "ShellUnavailableError";
  }
}

/** OSC 6969 markers (VS Code shell-integration style) delimit agent command capture. */
const BEGIN_MARKER = "\x1b]6969;b\x07";
const END_MARKER_RE = /\x1b\]6969;e;(-?\d+)\x07/;
const ANY_MARKER_RE = /\x1b\]6969;[be](?:;-?\d+)?\x07/g;
/** CSI / OSC noise (bracketed-paste, title, colors) stripped from model-facing output. */
const ANSI_RE = /\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-9;?]*[a-zA-Z]|\([0-9A-Za-z])/g;

const SCROLLBACK_CAP = 256 * 1024;
/** Cap in-memory per-command output to protect Electron main heap; overflow spills to disk. */
const OUTPUT_HEAD_CAP = 32 * 1024;
const OUTPUT_TAIL_CAP = 64 * 1024;
const WAIT_BUF_CAP = 64 * 1024;
const SANITIZER_PENDING_CAP = 512;
const VALID_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** One-shot spawn sync (marker install + sentinel echo). */
const SPAWN_SYNC_TIMEOUT_MS = 8_000;
/** Prompt wait during command interrupt / post-spawn cd. */
const READY_TIMEOUT_MS = 15_000;
const INTERRUPT_GRACE_MS = 2_000;
/** Brief pause after PTY spawn so login banners finish before PS0/PS1 setup. */
const SPAWN_BANNER_MS = 100;
/** Grace after SIGHUP before the PTY's whole process group is SIGKILLed. */
const PTY_FORCE_KILL_MS = 500;
const DEFAULT_COLS = 120;
const DEFAULT_ROWS = 40;

export interface AgentShellRunOptions {
  /** Absolute cwd for this call; emitted as `cd` when it differs from the last known cwd. */
  cwd?: string;
  timeoutS: number;
  signal?: AbortSignal;
  /** Live output chunks with OSC markers stripped (for chat tool cards). */
  onData?: (delta: string) => void;
  /** Scoped per-command environment overrides (`null` removes for this command). */
  env?: Readonly<Record<string, string | null>>;
}

export interface AgentShellRunResult {
  output: string;
  exitCode: number | null;
  /** True when the PTY was killed and respawned (environment reset; cwd restored). */
  restarted?: boolean;
}

export interface AgentShellOptions {
  /** Initial working directory. */
  cwd: string;
  /** Push raw PTY bytes to the renderer (same path as interactive terminals). */
  events: TerminalEvents;
  cols?: number;
  rows?: number;
  /** Optional stable id; defaults to a fresh UUID. */
  id?: string;
  /** Shell id from `EnvInfo.shells` (e.g. `wsl:Ubuntu-22.04`); omit for host default. */
  shell?: string;
}

let ptyModule: PtyModule | null | undefined;

async function loadPty(): Promise<PtyModule | null> {
  if (ptyModule !== undefined) return ptyModule;
  try {
    ptyModule = (await import("node-pty")) as unknown as PtyModule;
  } catch {
    ptyModule = null;
  }
  return ptyModule;
}

/** True when node-pty can be loaded and a usable agent shell binary exists. */
export async function agentShellAvailable(): Promise<boolean> {
  if ((await loadPty()) === null) return false;
  if (platform() === "win32") return true;
  return existsSync("/bin/bash") || existsSync("/usr/bin/bash");
}

interface AgentShellTarget {
  file: string;
  args: string[];
  kind: "bash" | "powershell";
  /** True when spawned through wsl.exe from a Windows host. */
  isWsl?: boolean;
  /** Host path -> path the spawned shell understands (identity outside WSL). */
  mapPath: (p: string) => string;
  /** Host path -> working directory node-pty can spawn in (identity outside WSL). */
  spawnCwd: (p: string) => string;
}

const identity = (p: string): string => p;

/**
 * SIGKILL a dead PTY's whole process group shortly after its shell was hung up.
 *
 * `IPty.kill()` sends SIGHUP to the shell only. A command the shell had started
 * (`sleep 30`, a dev server) is orphaned still holding the pty slave open, so the
 * master never sees EOF: node-pty's handle stays active, the process leaks, and a
 * host that has disposed every shell can still refuse to exit. node-pty puts the
 * child in its own session, so the negated pid addresses that whole group.
 *
 * The timer is unref'd — it must never be the thing keeping the process alive. If
 * the loop is already clean the process exits first and there is nothing to reap;
 * if a stuck pty is holding the loop open, this is what releases it.
 */
function reapProcessGroup(pid: number | undefined): void {
  if (process.platform === "win32" || typeof pid !== "number" || pid <= 0) return;
  const timer = setTimeout(() => {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // ESRCH: the group already exited, which is the outcome we wanted.
    }
  }, PTY_FORCE_KILL_MS);
  timer.unref?.();
}


function posixBash(): AgentShellTarget {
  // Require bash on POSIX: dash/sh has no PS0 so marker capture never starts.
  for (const file of ["/bin/bash", "/usr/bin/bash"]) {
    if (existsSync(file)) {
      return { file, args: ["--norc", "--noprofile"], kind: "bash", mapPath: identity, spawnCwd: identity };
    }
  }
  throw new ShellUnavailableError(
    "/bin/bash not found on POSIX; agent shell requires bash for PS0/PS1 marker capture",
  );
}

/**
 * Pick the executable backing the agent PTY. On Windows this follows the user's
 * configured default shell, so a WSL2 workspace gets a WSL2 agent shell instead
 * of a PowerShell one that cannot even reach the project directory.
 */
async function agentShellExecutable(shellId: string | undefined, cwd: string): Promise<AgentShellTarget> {
  if (platform() !== "win32") return posixBash();

  let info = await resolveShellInfo(shellId);
  // On Windows, if the workspace cwd is a WSL path (e.g. \\wsl.localhost\<distro>\... or //wsl.localhost/...)
  // and the configured shell is not already a WSL shell, switch to the WSL shell for that distro so
  // agent commands run inside the distro's Linux environment with bash rather than Windows PowerShell.
  if (info.kind !== "wsl") {
    const wslDistro = wslUncDistro(cwd);
    if (wslDistro) {
      const env = await detectEnv();
      const preferred = preferWslShellForCwd(env.shells, cwd) ?? `wsl:${wslDistro}`;
      info = await resolveShellInfo(preferred);
    }
  } else if (!shellId && !wslUncDistro(cwd)) {
    // If no explicit shell was configured and the workspace is on the Windows host (not WSL),
    // default to PowerShell rather than unexpectedly running commands in WSL.
    const pwsh = findPwsh();
    info = await resolveShellInfo(pwsh ? "pwsh" : "powershell");
  }

  if (info.kind === "wsl") {
    const distro = info.id.startsWith("wsl:") ? info.id.slice("wsl:".length) : (wslUncDistro(cwd) ?? "");
    const baseArgs = info.args ?? (distro ? ["-d", distro] : []);
    const launchArgs = wslLaunchArgs(distro, toWslPath(cwd), !baseArgs.includes("-d"));
    return {
      file: info.path,
      // `wsl.exe -d <distro>` starts the distro's login shell, which may be zsh
      // or fish; force bash so the PS0/PS1 markers below apply. --cd starts the
      // shell inside the workspace, so even a slow sentinel sync cannot leave
      // early commands running in the wrong directory.
      args: [
        ...baseArgs,
        ...launchArgs,
        "--",
        "bash",
        "--norc",
        "--noprofile",
      ],
      kind: "bash",
      isWsl: true,
      mapPath: toWslPath,
      spawnCwd: windowsSpawnCwd,
    };
  }

  // cmd.exe offers no prompt hook for marker capture, so anything that is not a
  // PowerShell falls back to one (preferring pwsh 7, which supports `&&`).
  const isPowerShell = /(?:pwsh|powershell)(?:\.exe)?$/i.test(info.path);
  return {
    file: isPowerShell ? info.path : (findPwsh() ?? "powershell.exe"),
    args: ["-NoLogo", "-NoProfile"],
    kind: "powershell",
    mapPath: identity,
    spawnCwd: identity,
  };
}

function stripMarkers(text: string): string {
  return text.replace(ANY_MARKER_RE, "");
}

function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

function cleanOutput(text: string): string {
  return stripAnsi(stripMarkers(text));
}

/**
 * Carry-state streaming ANSI/OSC/CSI/charset sanitizer. Holds back incomplete
 * escape sequences split across PTY chunks so raw ESC/[ fragments never leak
 * into model-facing output and following text is never swallowed.
 */
export class StreamSanitizer {
  private pending = "";

  push(chunk: string): string {
    const text = this.pending + chunk;
    this.pending = "";
    const splitAt = findIncompleteEscapeIndex(text);
    if (splitAt >= 0) {
      const tail = text.slice(splitAt);
      if (tail.length <= SANITIZER_PENDING_CAP) {
        this.pending = tail;
        return cleanOutput(text.slice(0, splitAt));
      }
      // Malformed / unterminated escape longer than cap: flush safely.
    }
    return cleanOutput(text);
  }

  flush(): string {
    if (!this.pending) return "";
    const tail = this.pending;
    this.pending = "";
    return cleanOutput(tail);
  }
}

/** Index of a trailing incomplete ESC/CSI/OSC/DCS/charset sequence, or -1. */
function findIncompleteEscapeIndex(text: string): number {
  const esc = text.lastIndexOf("\x1b");
  if (esc < 0) return -1;
  const tail = text.slice(esc);
  // Lone ESC at end of chunk
  if (tail.length === 1) return esc;
  const second = tail[1];
  // CSI: ESC [ params intermediate final (0x40-0x7E)
  if (second === "[") {
    for (let i = 2; i < tail.length; i++) {
      const c = tail.charCodeAt(i);
      if (c >= 0x40 && c <= 0x7e) return -1;
    }
    return esc;
  }
  // OSC: ESC ] ... (BEL or ST = ESC \)
  if (second === "]") {
    if (tail.includes("\x07") || tail.includes("\x1b\\")) return -1;
    return esc;
  }
  // DCS/APC/PM/SOS: ESC P / _ / ^ / X ... ST (ESC \)
  if (second === "P" || second === "_" || second === "^" || second === "X") {
    if (tail.includes("\x1b\\")) return -1;
    return esc;
  }
  // Charset designation: ESC ( / ) / * / + <char>
  if (second === "(" || second === ")" || second === "*" || second === "+") {
    return tail.length < 3 ? esc : -1;
  }
  return -1;
}

/** Bounded output collector: keeps head + rolling tail in memory and spills full overflow to a 0600 file. */
export class BoundedCapture {
  private head = "";
  private tail = "";
  private totalChars = 0;
  private spilled = false;
  private spillPath: string | null = null;
  private spillFd: number | null = null;

  append(chunk: string): void {
    if (!chunk) return;
    this.totalChars += chunk.length;
    if (!this.spilled) {
      if (this.head.length + chunk.length <= OUTPUT_HEAD_CAP) {
        this.head += chunk;
        return;
      }
      const room = OUTPUT_HEAD_CAP - this.head.length;
      if (room > 0) {
        this.head += chunk.slice(0, room);
      }
      const overflow = chunk.slice(Math.max(0, room));
      if (this.tail.length + overflow.length <= OUTPUT_TAIL_CAP) {
        this.tail += overflow;
        return;
      }
      this.startSpill();
      this.writeSpill(this.head);
      this.writeSpill(this.tail);
      this.writeSpill(overflow);
      this.tail = (this.tail + overflow).slice(-OUTPUT_TAIL_CAP);
      return;
    }
    this.writeSpill(chunk);
    this.tail = (this.tail + chunk).slice(-OUTPUT_TAIL_CAP);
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
      const dir = mkdtempSync(join(tmpdir(), "deyin-cmd-"));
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

/** Merge variable names into Windows WSLENV without duplicates. */
export function mergeWslEnv(existing: string | undefined, names: readonly string[]): string {
  const parts = (existing ?? "").split(":").filter(Boolean);
  const existingKeys = new Set(parts.map((p) => p.split("/")[0]?.toUpperCase()));
  for (const name of names) {
    if (!existingKeys.has(name.toUpperCase())) {
      parts.push(name);
      existingKeys.add(name.toUpperCase());
    }
  }
  return parts.join(":");
}

/** Escape a value for a PowerShell single-quoted literal. */
function escapePowerShellSingleQuotes(value: string): string {
  return value.replace(/'/g, "''");
}

/** PowerShell 5.1 & 7 compatible prompt marker setup (uses [char]27/[char]7, never PS7-only `e). */
export function buildPowerShellMarkerSetup(): string {
  return [
    "function prompt {",
    "  $code = 0; if (-not $?) { $code = if ($null -ne $LASTEXITCODE) { $LASTEXITCODE } else { 1 } };",
    '  [Console]::Write("$([char]27)]6969;e;$code$([char]7)");',
    '  "deyin> "',
    "}",
    "\r",
  ].join(" ");
}

/** PowerShell 5.1 & 7 compatible begin-marker command prefix (echo text never contains literal ESC). */
export function buildPowerShellBeginCommand(command: string): string {
  return `[Console]::Write("$([char]27)]6969;b$([char]7)"); ${command}\r`;
}

/** Scope per-command environment overrides so credentials/overrides take effect without leaking past the call. */
export function wrapCommandWithEnv(
  command: string,
  kind: "bash" | "powershell",
  env: Readonly<Record<string, string | null>> | undefined,
): string {
  if (!env) return command;
  const entries = Object.entries(env).filter(([k]) => VALID_ENV_KEY_RE.test(k));
  if (entries.length === 0) return command;

  if (kind === "powershell") {
    const save: string[] = ["$__deyinEnv=@{}"];
    const apply: string[] = [];
    const restore: string[] = [];
    for (const [key, val] of entries) {
      save.push(`$__deyinEnv['${key}']=[Environment]::GetEnvironmentVariable('${key}','Process')`);
      if (val === null) {
        apply.push(`Remove-Item -Path 'Env:${key}' -ErrorAction SilentlyContinue`);
      } else {
        apply.push(`$env:${key}='${escapePowerShellSingleQuotes(val)}'`);
      }
      restore.push(
        `if ($null -eq $__deyinEnv['${key}']) { Remove-Item -Path 'Env:${key}' -ErrorAction SilentlyContinue } else { $env:${key}=$__deyinEnv['${key}'] }`,
      );
    }
    return `${save.join("; ")}; try { ${apply.join("; ")}; ${command} } finally { ${restore.join("; ")}; Remove-Variable __deyinEnv -ErrorAction SilentlyContinue }`;
  }

  const setup = entries
    .map(([key, val]) => (val === null ? `unset ${key}` : `export ${key}='${escapeSingleQuotes(val)}'`))
    .join("; ");
  return `( ${setup}; ${command}\n)`;
}

function escapeSingleQuotes(path: string): string {
  return path.replace(/'/g, `'\\''`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Mirrors into deyin.log on desktop via console mirroring. */
function shellLog(level: "debug" | "warn", message: string): void {
  if (level === "debug" && process.env.DEYIN_AGENT_SHELL_DEBUG !== "1") return;
  const line = `[agent-shell] ${message}`;
  if (level === "warn") console.warn(line);
  else console.log(line);
}

/**
 * Persistent PTY-backed shell owned by one agent thread. Commands run serially;
 * cwd/env persist between calls. Output is streamed both to TerminalEvents (for
 * an attachable Agent tab) and to per-call onData (for live tool cards).
 */
export class AgentShell {
  readonly id: string;
  private term: IPty | null = null;
  private kind: "bash" | "powershell" = "bash";
  private readonly events: TerminalEvents;
  private readonly cols: number;
  private readonly rows: number;
  private readonly shellId: string | undefined;
  private mapPath: (p: string) => string = identity;
  private cwd: string;
  private scrollback = "";
  private queue: Promise<unknown> = Promise.resolve();
  private dataHandlers = new Set<(chunk: string) => void>();
  private exitHandlers = new Set<() => void>();
  private disposed = false;
  private ready = false;
  /** PTYs killed for intentional recycle — suppress termExit until their onExit fires. */
  private suppressExitFor = new Set<IPty>();

  constructor(opts: AgentShellOptions) {
    this.id = opts.id ?? randomUUID();
    this.cwd = opts.cwd;
    this.events = opts.events;
    this.cols = opts.cols ?? DEFAULT_COLS;
    this.rows = opts.rows ?? DEFAULT_ROWS;
    this.shellId = opts.shell;
  }

  /** Session-leader pid of the live PTY, or null when no shell is running. */
  get pid(): number | null {
    return this.term?.pid ?? null;
  }

  /** Ring-buffer of raw PTY output for late-attaching tabs. */
  getScrollback(): string {
    return this.scrollback;
  }

  write(data: string): void {
    this.term?.write(data);
  }

  resize(cols: number, rows: number): void {
    this.term?.resize(cols, rows);
  }

  /** Serialised command execution against the persistent shell. */
  run(command: string, opts: AgentShellRunOptions): Promise<AgentShellRunResult> {
    const next = this.queue.then(() => this.runExclusive(command, opts));
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  dispose(): void {
    this.disposed = true;
    const hadTerm = this.term !== null;
    // Suppress the async node-pty onExit; we emit a single termExit below.
    this.killTerm({ suppressExit: true });
    // Wake waitForPrompt / execOnce listeners that may have missed a raced onExit.
    for (const h of [...this.exitHandlers]) {
      try {
        h();
      } catch {
        // ignore listener errors
      }
    }
    if (hadTerm) this.events.onExit(this.id, 0);
  }

  /** Ensure the PTY is up and the prompt markers are installed. */
  async ensureStarted(): Promise<void> {
    if (this.disposed) throw new Error("AgentShell has been disposed.");
    if (this.term && this.ready) return;
    await this.spawn();
  }

  private killTerm(opts?: { suppressExit?: boolean }): void {
    const t = this.term;
    this.term = null;
    this.ready = false;
    if (!t) return;
    if (opts?.suppressExit) this.suppressExitFor.add(t);
    const pid = t.pid;
    try {
      t.kill();
    } catch {
      // Keep suppressExitFor entry so a late onExit still suppresses double termExit.
    }
    reapProcessGroup(pid);
  }

  private async spawn(): Promise<void> {
    if (this.disposed) throw new Error("AgentShell has been disposed.");
    const pty = await loadPty();
    if (!pty) throw new ShellUnavailableError("Terminal support is unavailable (node-pty not built).");
    if (this.disposed) throw new Error("AgentShell has been disposed.");

    // Recycle path: suppress exit for the old PTY so the Agent tab stays alive under the same id.
    this.killTerm({ suppressExit: true });
    if (this.disposed) throw new Error("AgentShell has been disposed.");

 const target = await agentShellExecutable(this.shellId, this.cwd);
    if (this.disposed) throw new Error("AgentShell has been disposed.");
    this.kind = target.kind;
    this.mapPath = target.mapPath;
    const startCwd = target.spawnCwd(this.cwd);

    const spawnEnv: Record<string, string | undefined> = {
      ...process.env,
      DEYIN_AGENT: "1",
      TERM: "xterm-256color",
      PAGER: "cat",
      GIT_PAGER: "cat",
      LESS: "-FRX",
    };
    if (target.isWsl) {
      spawnEnv.WSLENV = mergeWslEnv(process.env.WSLENV, ["DEYIN_AGENT", "PAGER", "GIT_PAGER", "LESS"]);
    }

    const term = pty.spawn(target.file, target.args, {
      name: "xterm-color",
      cols: this.cols,
      rows: this.rows,
      cwd: startCwd,
      env: spawnEnv,
    });
    this.term = term;

    term.onData((data) => {
      this.appendScrollback(data);
      this.events.onData(this.id, data);
      for (const h of this.dataHandlers) h(data);
    });
    term.onExit((e) => {
      const suppress = this.suppressExitFor.delete(term);
      if (this.term === term) {
        this.term = null;
        this.ready = false;
      }
      // Skip UI exit during intentional recycle — same id keeps streaming after respawn.
      if (!suppress) {
        this.events.onExit(this.id, e.exitCode ?? 0);
      }
      for (const h of this.exitHandlers) h();
    });

    const syncStarted = Date.now();
    shellLog("debug", `spawn ${target.kind} via ${target.file} (cwd ${startCwd})`);

    // Let the shell finish its login banner before we overwrite the prompt.
    await sleep(SPAWN_BANNER_MS);
    if (this.disposed || this.term !== term) {
      if (this.term === term) this.killTerm({ suppressExit: false });
      if (this.disposed) {
        throw new Error("AgentShell disposed during spawn");
      }
      throw new ShellUnavailableError("AgentShell process exited during startup.");
    }

    this.writeMarkerSetup(term);

    // One readiness probe: install OSC markers, echo a unique sentinel, and
    // wait for that echo plus the following prompt marker in a single listener
    // so stale end-markers from the login banner cannot false-positive.
    const sentinel = `__DEYIN_READY_${Date.now()}__`;
    try {
      const synced = this.waitForSentinelPrompt(sentinel, SPAWN_SYNC_TIMEOUT_MS);
      if (this.kind === "powershell") {
        term.write(`[Console]::Write("$([char]27)]6969;b$([char]7)"); Write-Output '${sentinel}'\r`);
      } else {
        term.write(`printf '\\033]6969;b\\007'; echo ${sentinel}\n`);
      }
      await synced;
      shellLog("debug", `spawn sync ok in ${Date.now() - syncStarted}ms`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      shellLog("warn", `spawn sync failed (${message}); marking shell ready anyway`);
    }
    if (this.disposed || this.term !== term) {
      if (this.term === term) this.killTerm({ suppressExit: false });
      if (this.disposed) {
        throw new Error("AgentShell disposed during spawn");
      }
      throw new ShellUnavailableError("AgentShell process exited during startup.");
    }
    this.ready = true;

    // wsl.exe had to be launched from a Windows directory; move the shell to the
    // translated project path before any command runs. Also restores cwd on recycle.
    if (target.mapPath(this.cwd) !== startCwd) {
      await this.execOnce(this.cdCommand(this.cwd), READY_TIMEOUT_MS / 1000, undefined, undefined);
    }
  }

  private appendScrollback(data: string): void {
    this.scrollback += data;
    if (this.scrollback.length > SCROLLBACK_CAP) {
      this.scrollback = this.scrollback.slice(this.scrollback.length - SCROLLBACK_CAP);
    }
  }

  private writeMarkerSetup(term: IPty): void {
    if (this.kind === "powershell") {
      term.write(buildPowerShellMarkerSetup());
      return;
    }
    // bash/sh: PS0 fires just before command execution; PS1 after with exit code.
    const bashBootstrap = [
      'if [ -d "$HOME/.nvm/versions/node" ]; then',
      '  _deyin_node="$(command ls -d "$HOME"/.nvm/versions/node/* 2>/dev/null | tail -n 1)/bin";',
      '  [ -d "$_deyin_node" ] && export PATH="$_deyin_node:$PATH";',
      '  unset _deyin_node;',
      'fi;',
      '[ -d "$HOME/.local/bin" ] && export PATH="$HOME/.local/bin:$PATH";',
      '[ -d "$HOME/bin" ] && export PATH="$HOME/bin:$PATH";',
      "export PAGER=cat GIT_PAGER=cat LESS=-FRX;",
      "PS0=$'\\033]6969;b\\007'; PS1=$'\\033]6969;e;${?}\\007deyin$ '; PS2=''; set +H; export PS0 PS1 PS2\n",
    ].join(" ");
    term.write(bashBootstrap);
  }

  private waitForPrompt(timeoutMs: number): Promise<number> {
    return new Promise((resolve, reject) => {
      let buf = "";
      const onData = (chunk: string) => {
        buf += chunk;
        if (buf.length > WAIT_BUF_CAP) buf = buf.slice(-WAIT_BUF_CAP);
        const m = END_MARKER_RE.exec(buf);
        if (m) {
          cleanup();
          resolve(Number(m[1]));
        }
      };
      const onExit = () => {
        cleanup();
        reject(new Error("Agent shell exited while waiting for prompt"));
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("Timed out waiting for agent shell prompt"));
      }, timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        this.dataHandlers.delete(onData);
        this.exitHandlers.delete(onExit);
      };
      this.dataHandlers.add(onData);
      this.exitHandlers.add(onExit);
    });
  }

  /** Resolve once `needle` appears and a subsequent end-marker prompt is seen. */
  private waitForSentinelPrompt(needle: string, timeoutMs: number): Promise<number> {
    return new Promise((resolve, reject) => {
      let buf = "";
      let sawBegin = false;
      let sawNeedle = false;
      const onData = (chunk: string) => {
        buf += chunk;
        if (buf.length > WAIT_BUF_CAP) buf = buf.slice(-WAIT_BUF_CAP);
        // PTYs echo the command before executing it. That echoed line contains
        // the sentinel too, so only accept the sentinel after the OSC begin
        // marker emitted immediately before command output.
        if (!sawBegin) {
          const beginAt = buf.indexOf(BEGIN_MARKER);
          if (beginAt < 0) return;
          sawBegin = true;
          buf = buf.slice(beginAt + BEGIN_MARKER.length);
        }
        if (!sawNeedle) {
          const needleAt = buf.indexOf(needle);
          if (needleAt < 0) return;
          sawNeedle = true;
          // Keep only the tail after the real output sentinel so a prior
          // end-marker from the echoed command cannot false-positive.
          buf = buf.slice(needleAt + needle.length);
        }
        const m = END_MARKER_RE.exec(buf);
        if (m) {
          cleanup();
          resolve(Number(m[1]));
        }
      };
      const onExit = () => {
        cleanup();
        reject(new Error("Agent shell exited while waiting for ready sentinel"));
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for ready sentinel ${needle}`));
      }, timeoutMs);
      const cleanup = () => {
        clearTimeout(timer);
        this.dataHandlers.delete(onData);
        this.exitHandlers.delete(onExit);
      };
      this.dataHandlers.add(onData);
      this.exitHandlers.add(onExit);
    });
  }

  private async runExclusive(command: string, opts: AgentShellRunOptions): Promise<AgentShellRunResult> {
    if (this.disposed) throw new Error("AgentShell has been disposed.");
    // Was the PTY up and prompt-synced before this call? If not, the command may
    // slip through before output capture starts (see the guard below).
    const wasReady = this.ready && this.term !== null;
    await this.ensureStarted();

    let restarted = false;
    if (opts.cwd && opts.cwd !== this.cwd) {
      const cdResult = await this.execOnce(this.cdCommand(opts.cwd), opts.timeoutS, opts.signal, undefined);
      if (cdResult.restarted) restarted = true;
      if (cdResult.exitCode !== 0 && cdResult.exitCode !== null) {
        return {
          output: `Failed to change directory to ${opts.cwd}\n${cdResult.output}`,
          exitCode: cdResult.exitCode,
          restarted,
        };
      }
      this.cwd = opts.cwd;
    }

    const commandWithEnv = wrapCommandWithEnv(command, this.kind, opts.env);
    const result = await this.execOnce(commandWithEnv, opts.timeoutS, opts.signal, opts.onData);
    // A command that runs while the shell is still syncing its prompt markers can
    // finish before capture starts, surfacing as a silent empty result. Label it
    // so the model retries instead of concluding the command printed nothing.
    if (!wasReady && result.exitCode === 0 && !result.output.trim()) {
      result.output = "(no output captured \u2014 the shell was still starting; run the command again)";
    }
    return { ...result, restarted: restarted || result.restarted };
  }

  private cdCommand(cwd: string): string {
    if (this.kind === "powershell") {
      return `Set-Location -LiteralPath '${cwd.replace(/'/g, "''")}'`;
    }
    return `cd -- '${escapeSingleQuotes(this.mapPath(cwd))}'`;
  }

  private execOnce(
    command: string,
    timeoutS: number,
    signal: AbortSignal | undefined,
    onData: ((delta: string) => void) | undefined,
  ): Promise<AgentShellRunResult> {
    return new Promise((resolve) => {
      if (!this.term) {
        resolve({ output: "(agent shell not running)", exitCode: null });
        return;
      }

      let raw = "";
      let capturing = false;
      const sanitizer = new StreamSanitizer();
      const capture = new BoundedCapture();
      let settled = false;
      let timedOut = false;
      let cancelled = false;
      let restarted = false;

      const emitClean = (chunk: string) => {
        const clean = sanitizer.push(chunk);
        if (!clean) return;
        capture.append(clean);
        onData?.(clean);
      };

      const onChunk = (chunk: string) => {
        raw += chunk;
        if (!capturing) {
          const beginAt = raw.indexOf(BEGIN_MARKER);
          if (beginAt < 0) {
            const endMatch = END_MARKER_RE.exec(raw);
            if (endMatch) {
              capturing = true;
              emitClean(raw.slice(0, endMatch.index));
              finish(Number(endMatch[1]));
              return;
            }
            if (raw.length > WAIT_BUF_CAP) raw = raw.slice(-WAIT_BUF_CAP);
            return;
          }
          capturing = true;
          raw = raw.slice(beginAt + BEGIN_MARKER.length);
          if (!raw) return;
        }

        const endMatch = END_MARKER_RE.exec(raw);
        if (endMatch) {
          emitClean(raw.slice(0, endMatch.index));
          finish(Number(endMatch[1]));
          return;
        }
        // Hold back a possible incomplete trailing OSC end marker (`\x1b]6969;e;...`).
        const incomplete = raw.lastIndexOf("\x1b]");
        if (incomplete >= 0 && incomplete > raw.length - 48) {
          emitClean(raw.slice(0, incomplete));
          raw = raw.slice(incomplete);
        } else {
          emitClean(raw);
          raw = "";
        }
      };

      const onExit = () => {
        finish(null);
      };

      const finish = (exitCode: number | null) => {
        if (settled) return;
        settled = true;
        cleanup();
        const tail = sanitizer.flush();
        if (tail) {
          capture.append(tail);
          onData?.(tail);
        }
        let out = capture.finish().replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        // Drop echoed prompt line if it leaked in.
        out = out.replace(/(?:^|\n)deyin[$>]\s*$/g, "").trimEnd();
        if (timedOut) out += `${out ? "\n" : ""}(command timed out after ${timeoutS}s and was killed)`;
        else if (cancelled) out += `${out ? "\n" : ""}(command cancelled by the user)`;
        if (restarted) out += `${out ? "\n" : ""}(shell restarted; environment reset)`;
        else if (exitCode !== null && exitCode !== 0) out += `${out ? "\n" : ""}(exit code ${exitCode})`;
        resolve({ output: out || "(no output)", exitCode, restarted });
      };

      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.dataHandlers.delete(onChunk);
        this.exitHandlers.delete(onExit);
      };

      let interrupting = false;
      const interruptAndMaybeRecycle = async (reason: "timeout" | "cancel") => {
        if (settled || interrupting) return;
        interrupting = true;
        if (reason === "timeout") timedOut = true;
        else cancelled = true;

        // Detach handlers before SIGINT/recycle so kill's onExit cannot settle
        // this run early. cleanup() owns onChunk/onExit removal.
        cleanup();

        try {
          this.term?.write("\x03");
        } catch {
          // ignore
        }
        try {
          const code = await this.waitForPrompt(INTERRUPT_GRACE_MS);
          finish(code);
          return;
        } catch {
          // Shell did not recover — recycle.
        }
        restarted = true;
        if (this.disposed) {
          finish(null);
          return;
        }
        try {
          await this.spawn();
        } catch {
          // leave ready=false (includes disposed-during-spawn)
        }
        finish(null);
      };

      const onAbort = () => {
        void interruptAndMaybeRecycle("cancel");
      };

      const timer = setTimeout(() => {
        void interruptAndMaybeRecycle("timeout");
      }, timeoutS * 1000);

      this.dataHandlers.add(onChunk);
      this.exitHandlers.add(onExit);

      if (signal?.aborted) {
        void interruptAndMaybeRecycle("cancel");
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });

      if (this.kind === "powershell") {
        // Emit BEGIN_MARKER dynamically via [char]27/[char]7 so the ConPTY echo of the
        // command text never triggers capture prematurely and PS 5.1 + 7 both work.
        this.term.write(buildPowerShellBeginCommand(command));
      } else {
        this.term.write(`printf '\\033]6969;b\\007'; ${command}\n`);
      }
    });
  }
}
