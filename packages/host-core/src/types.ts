import type { DeyinConfig } from "./config.js";
import type { ImageModelParams } from "./image-model-params.js";
import type { VideoModelParams } from "./video-model-params.js";
import type { SecureFormRequest } from "./bots/secure-form.js";
import type { RoutineServerView } from "./bots/engine-view.js";

export interface UserProfile {
  sub: string;
  email?: string;
  name?: string;
  picture?: string;
  plan?: string;
}

export interface ModelReasoningMeta {
  /** Allowed effort values from the catalog, highest first. `null` = all gateway values. */
  supportedEfforts?: string[] | null;
  defaultEffort?: string;
  defaultEnabled?: boolean;
  /** When true, reasoning cannot be disabled — hide Off. */
  mandatory?: boolean;
  supportsMaxTokens?: boolean;
}

export interface ModelInfo {
  id: string;
  name: string;
  contextLength?: number;
  maxOutputTokens?: number;
  /** Accepts image inputs: true/false when known, undefined when the catalog does not say (API decides). */
  vision?: boolean;
  /** "image" models generate pictures; "video" models use POST /v1/videos. */
  kind?: "chat" | "image" | "video";
  /**
   * Chat model that can return generated images inside its completion
   * (Gemini flash-image / nano-banana). Streams like any chat model; the picture
   * arrives attached to the assistant message.
   */
  imageOutput?: boolean;
  /** Per-model reasoning effort options from the catalog (`GET /models`). */
  reasoning?: ModelReasoningMeta;
}

export interface FileNode {
  name: string;
  path: string;
  type: "file" | "directory";
  children?: FileNode[];
}

/** Where the active workspace lives — local disk or a remote SSH host. */
export type WorkspaceLocation =
  | { kind: "local"; root: string }
  /** `root` is an absolute POSIX path on the remote machine. */
  | { kind: "remote"; hostId: string; root: string };

/** One row in the in-app folder browser (directories only). */
export interface DirectoryEntry {
  name: string;
  path: string;
  kind: "directory" | "file";
}

export type WorkspaceConnectionState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "error";

/** Authoritative workspace state owned by the host. */
export interface WorkspaceState {
  location: WorkspaceLocation | null;
  connected: boolean;
  connectionState: WorkspaceConnectionState;
  /** Human label for the UI, e.g. `~/github/foo` or `user@host:/path`. */
  label: string;
  error?: string;
}

export interface Bootstrap {
  config: Pick<DeyinConfig, "oauthIssuer" | "apiBaseUrl" | "clientId">;
  user: UserProfile | null;
  workspaceRoot: string | null;
  workspaceState?: WorkspaceState;
  version: string;
  /** Which runtime hosts the renderer: the Electron shell or a browser tab. */
  platform: "desktop" | "web";
  /**
   * Hosted web at chat.openference.com: plain chat only (no host-server, no
   * agent tools). Full agent runs in the desktop app.
   */
  chatOnly?: boolean;
  /** User home directory, for `~`-shortening workspace paths in the UI. */
  homeDir?: string | null;
}

export interface TerminalCreateOptions {
  cwd?: string;
  cols?: number;
  rows?: number;
  /** A shell id from EnvInfo.shells (e.g. "wsl:Ubuntu-22.04"), or an executable path. */
  shell?: string;
}

export interface TerminalDataEvent {
  id: string;
  data: string;
}

export interface TerminalExitEvent {
  id: string;
  exitCode: number;
}

/** An image sent with a chat message (base64, no `data:` prefix). */
export interface ChatMessageImage {
  /** MIME type, e.g. `image/png`. */
  mediaType: string;
  base64: string;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
  /**
   * Images sent with this message. Every plain-chat wire format turns them into its own image
   * content part, so the model the user picked reads them directly; no separate vision step.
   */
  images?: ChatMessageImage[];
}

/* Projects & threads --------------------------------------------------------
 * The renderer's session model: a project is a workspace folder holding chat
 * threads; each thread is a timeline of structured events. Persisted per
 * profile via ProjectsStore (desktop: projects.json, web: localStorage). */

/**
 * The three products behind the sidebar's product switcher. Each owns its own shell:
 * Deyin Code (workspaces and coding sessions), Deyin Bot (a roster of durable Bots) and
 * Deyin Conductor (pipelines of external coding agents).
 */
export type ProductId = "code" | "bot" | "conductor";

/** Composer interaction mode (Cursor-style), independent of the access ApprovalMode. */
export type ChatMode = "agent" | "plan" | "ask" | "delivery" | "conductor";

export type AgentTodoStatus = "pending" | "in_progress" | "completed" | "cancelled";

/** One checklist entry of the in-chat todo card (status added later; `done` kept
 *  so timelines persisted by older builds still render). */
export interface PlanStep {
  text: string;
  done: boolean;
  status?: AgentTodoStatus;
  acceptanceCriteria?: string;
  signedOff?: boolean;
}

/** One rendered line of a chat file-card diff snippet (persisted with the thread). */
export interface DiffSnippetLine {
  type: "context" | "add" | "del";
  text: string;
  oldNo: number | null;
  newNo: number | null;
}

/** What one run cost in model requests. `requests` is every HTTP request sent, replays and goal reviews included. */
export interface RunRequestStats {
  /** Loop steps kept in the transcript (replays are not steps). */
  steps: number;
  requests: number;
  /** Requests replayed after a transient failure or cut-off stream. */
  replays: number;
  reviewerCalls: number;
}

/**
 * A picture the user sent with a message. The bytes live in the thread's image store (the same one
 * generated images use); the event keeps only the file name so thread storage stays small.
 */
export interface ThreadImageRef {
  file: string;
}

export type ThreadEvent =
  | {
      kind: "user";
      text: string;
      attachments?: ContextAttachment[];
      linkedThreadIds?: string[];
      /** Images sent with this message, shown above the text in the bubble. */
      images?: ThreadImageRef[];
    }
  | { kind: "assistant"; text: string }
  | {
      kind: "reasoning";
      text: string;
      seconds?: number;
      /** Loop step (one model request) that produced this reasoning. */
      step?: number;
      /** Epoch ms when the reasoning stream began and ended; bound the block's wall-clock time. */
      startedAt?: number;
      endedAt?: number;
    }
  | { kind: "plan"; steps: PlanStep[]; badge?: string }
  /** Compact plan artifact in chat; full markdown lives in the Plan tab. */
  | { kind: "plan-ready"; title?: string; fileName?: string; preview?: string }
  /** One-page website artifact in chat; full HTML lives in the Preview tab. */
  | { kind: "page-ready"; title?: string; fileName?: string; preview?: string }
  | {
      kind: "file";
      name: string;
      subtitle: string;
      adds: number;
      dels: number;
      /** Capped color-coded diff excerpt rendered inside the chat card. */
      snippet?: DiffSnippetLine[];
      /** Changed lines beyond the snippet cap ("… N more"). */
      snippetMore?: number;
      /** Run this edit belongs to — the undo checkpoint the chat card restores. */
      checkpointId?: string;
      /** Loop step (one model request) whose tool call made this edit. */
      step?: number;
    }
  | { kind: "model-switch"; from: string; to: string }
  /** Timeline note for the /goal command; text null = goal cleared. `replaced` marks a new
   *  objective that took over from an unfinished goal ("Goal updated"). */
  | { kind: "goal-set"; text: string | null; replaced?: boolean }
  /** Timeline-only readout from a bare `/goal`; never sent to the model. */
  | { kind: "goal-status"; text: string }
  | { kind: "skill"; name: string }
  | { kind: "thought"; label: string; checkpointId?: string; revertable?: boolean }
  | { kind: "worked"; actions: number; seconds?: number }
  | {
      kind: "tool";
      name: string;
      summary: string;
      /** Working directory the call ran in (bash cards show it next to the command). */
      cwd?: string;
      result?: string;
      ok?: boolean;
      denied?: boolean;
      /** Epoch ms when the call started (set by tool-start). */
      startedAt?: number;
      /** Wall-clock duration (set by tool-end). */
      durationMs?: number;
      /** Loop step (one model request) that issued this call; calls of one step share it. */
      step?: number;
    }
  /** Live subagent (task tool) run: spawn → progress lines → done/failed. */
  | {
      kind: "subagent";
      id: string;
      name: string;
      status: "running" | "done" | "failed";
      /** Latest activity line (shown under the name on the card). */
      line?: string;
      ms?: number;
      /** Truncated delegation prompt, for the Agent panel header. */
      prompt?: string;
      /** Every progress line seen so far — the Agent panel's activity log. */
      lines?: string[];
      /** The subagent's final report (truncated), rendered in the Agent panel. */
      report?: string;
    }
  /** Per-run token-optimization summary card (compression + cache savings). */
  | {
      kind: "optimization";
      originalInputTokens: number;
      compressedInputTokens: number;
      compressionRatio: number;
      cachedPromptTokens: number;
      toolCacheHits: number;
      toolCacheMisses: number;
      responseCacheHits: number;
      responseCacheMisses: number;
      estimatedCostSavingsUsd: number;
      sessionCacheHit?: number;
      sessionCacheMiss?: number;
      cacheHitRate?: number;
      prefixChanged?: boolean;
      changeReasons?: Array<"system" | "tools" | "prune" | "fold" | "overflow">;
    }
  | { kind: "evidence-gate"; code: string; message: string }
  | {
      kind: "evidence-sign-off";
      stepId: string;
      verificationCommand: string;
      diffSummary: string;
      reviewNotes?: string;
    }
  | {
      kind: "compaction-notice";
      compaction: "notice" | "prune" | "fold" | "fold-failed" | "exhausted";
      truncatedToolResults: number;
      truncatedToolArgs: number;
      droppedMessages: number;
      reclaimedTokens: number;
      summary?: string;
    }
  /** End-of-run request accounting, so the number of model requests is checkable rather than guessed from rows. */
  | ({ kind: "run-stats" } & RunRequestStats)
  | { kind: "error"; text: string };

export interface Thread {
  id: string;
  title: string;
  /** The Deyin Bot this thread is a conversation with. Absent for Code and Conductor threads. */
  botId?: string;
  /** Epoch ms of the last activity; the sidebar renders it as a relative age. */
  updatedAt: number;
  events: ThreadEvent[];
  /** Composer mode this thread runs in; defaults to "agent". */
  mode?: ChatMode;
  /** Model selected in the composer for this thread (defaults to app defaultModel). */
  model?: string;
  /** Provider for `model`; defaults to openference when omitted. */
  providerId?: string;
  /** Mode before entering plan mode; used by ExitPlanMode. */
  previousMode?: ChatMode;
  /** Whether the user approved the latest plan via ExitPlanMode. */
  planApproved?: boolean;
  /** Markdown produced by the latest plan-mode run; feeds the Plan tab. */
  planMarkdown?: string;
  /** Path to the latest plan artifact on disk. */
  planFilePath?: string;
  /** Latest one-page website artifact for the Preview tab. */
  pageTitle?: string;
  pageFileName?: string;
  /** Latest agent todo list; feeds the pinned task list above the composer. */
  todos?: AgentTodoItem[];
  pinned?: boolean;
  archived?: boolean;
  unread?: boolean;
  /** Goal-mode objective for this thread (set from the composer). */
  goal?: ThreadGoal;
}

/** Durable goal state for the reviewer-driven /goal loop. */
export interface ThreadGoal {
  /** Stable id for this goal instance; a new goal gets a new id. */
  id?: string;
  /** The objective text, as set by `/goal <objective>` (or the agent's restatement of it). */
  text: string;
  /** What the user typed, when the agent restated it; lets the timeline note follow the rewrite. */
  rewrittenFrom?: string;
  /**
   * active   — the loop keeps admitting continuations until a verdict ends it
   * paused   — stopped by the user (`/goal pause`), the reviewer, or a restart
   * done     — the reviewer confirmed the objective is met
   * blocked  — the reviewer says it cannot proceed (missing access, hard blocker)
   * exhausted— the round budget ran out before the objective was met
   */
  status: "active" | "paused" | "done" | "blocked" | "exhausted" | "met" | "unmet";
  /** ISO timestamps. */
  setAt?: string;
  reportedAt?: string;
  /** Last reviewer reason (or report_goal_met reason). */
  reason?: string;
  /** Continuation rounds already admitted. */
  rounds?: number;
  /** Ceiling on continuation rounds; reached rounds stops the loop. */
  maxRounds?: number;
  /** Process boot id that armed this goal; a goal from an earlier boot is paused. */
  boot?: string;
  /** ISO timestamp of the last state write. */
  updatedAt?: string;
}

/* Checkpoint revert ----------------------------------------------------------- */

/** One applied file mutation recorded for undo / checkpoint revert. */
export interface FileCheckpointEntry {
  path: string;
  operation: "write" | "edit" | "delete";
  before: string;
  after: string;
  checkpointId: string;
  appliedAt: number;
  revertedAt?: number;
}

/** Result of a checkpoint revert operation. */
export interface RevertResult {
  ok: boolean;
  revertedPaths: string[];
  failed?: string;
  rolledBack?: boolean;
  error?: string;
}

/* Change review queue --------------------------------------------------------- */

/** Whether write/edit/delete go through the user review queue. */
export type ReviewMode = "off" | "on";

/** One queued file mutation awaiting user approval (desktop review mode). */
export interface PendingChange {
  id: string;
  threadId: string;
  path: string;
  before: string;
  after: string;
  tool: "write" | "edit" | "delete";
  status: "pending" | "approved" | "rejected";
  createdAt: number;
}

/* Composer context attachments ------------------------------------------------ */

/** An @-mentioned file/folder attached to an outgoing message. */
export interface ContextAttachment {
  path: string;
  kind: "file" | "folder";
  label?: string;
}

/** A #-mentioned thread linked as context. */
export interface LinkedThreadRef {
  threadId: string;
  title?: string;
  preview?: string;
}

/** Compact commit summary (Git tab history list). */
export interface GitLogEntry {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  date: string;
}

/* MCP catalog / modules / OAuth ------------------------------------------------ */

export type McpAuthMode = "none" | "token" | "oauth" | "token-or-oauth";

export type McpCatalogCategory =
  | "cloud-infra"
  | "communication"
  | "database"
  | "design"
  | "devtools"
  | "local"
  | "monitoring"
  | "payments"
  | "project-mgmt";

export interface McpCatalogSecret {
  envKey: string;
  label: string;
  required?: boolean;
}

export interface McpCatalogEntry {
  id: string;
  name: string;
  description: string;
  category: McpCatalogCategory;
  vendor?: string;
  /** Surfaced in the catalog's default "Featured" filter. */
  featured?: boolean;
  transport: "stdio" | "sse" | "http";
  auth: McpAuthMode;
  url?: string;
  command?: string;
  args?: string[];
  headers?: Record<string, string>;
  secrets?: McpCatalogSecret[];
  docsUrl?: string;
}

export interface McpCatalogInstallInput {
  entryId: string;
  secrets?: Record<string, string>;
  useOAuth?: boolean;
}

export interface McpModuleManifest {
  id: string;
  name: string;
  vendor?: string;
  category?: McpCatalogCategory;
  version: number;
  installedAt: string;
  source: "catalog" | "custom";
  catalogEntryId?: string;
  authMode?: McpAuthMode;
  usesNativeOAuth?: boolean;
  docsUrl?: string;
}

export type McpAuthStatus = "none" | "authenticated" | "expired";

export interface McpAuthResult {
  ok: boolean;
  message: string;
  /** Tools discovered on the post-auth connection check. */
  toolCount?: number;
}

/* Agent diagnostics (main-process ring buffers, surfaced in Settings) ------- */

export interface AgentCacheInvalidationEntry {
  at: number;
  threadId: string;
  reasons: string[];
  prefixHash?: string;
  logRewriteVersion?: number;
  hitRate?: number;
}

/** Kept for cache invalidation history; coordinator/fleet entries removed with those features. */
export interface AgentEvidenceEntry {
  at: number;
  threadId: string;
  code: string;
  message: string;
}

export interface AgentDiagnostics {
  cache: {
    prefixShape: {
      prefixHash: string;
      systemHash: string;
      toolsHash: string;
      logRewriteVersion: number;
      toolSchemaTokens: number;
    } | null;
    invalidationHistory: AgentCacheInvalidationEntry[];
    sessionHit: number;
    sessionMiss: number;
    hitRate: number;
  };
  evidence: AgentEvidenceEntry[];
}

export interface Project {
  id: string;
  /** Display name — the folder basename for folder-backed projects. */
  name: string;
  /** Absolute path of the workspace folder; null for the default chat-only project. */
  root: string | null;
  /** Preferred location model; `root` mirrors local paths for compat. */
  location?: WorkspaceLocation;
  /** ISO timestamp — powers the Recents list in the project picker. */
  lastOpenedAt?: string;
  threads: Thread[];
}

/** The persistable slice of the renderer's project/session state. */
export interface ProjectsState {
  projects: Project[];
  activeProjectId: string | null;
  activeThreadId: string | null;
  /** Mirrors the active project's root; owned by the host (terminal/files cwd). */
  workspaceRoot: string | null;
}

/* Environment ------------------------------------------------------------- */

export interface ShellInfo {
  /** Stable id used by TerminalCreateOptions.shell. */
  id: string;
  /** Human label, e.g. "WSL2 · Ubuntu-22.04". */
  label: string;
  path: string;
  args?: string[];
  kind: "wsl" | "posix" | "windows";
}

export interface EnvInfo {
  /** "win32" | "linux" | "darwin" | "web" */
  platform: string;
  arch: string;
  /** True when WSL2 is available (Windows host) or we are running inside WSL2. */
  wsl2: boolean;
  wslDistros: string[];
  shells: ShellInfo[];
  /** Id of the shell terminals default to. */
  defaultShell: string;
  hostname: string;
}

/* Settings ---------------------------------------------------------------- */

export type ApprovalMode = "full-access" | "ask-first" | "read-only";

/** Persisted per-step onboarding progress (account state is derived live). */
export interface OnboardProgress {
  workspaceOpened: boolean;
  terminalUsed: boolean;
  taskRun: boolean;
}

export interface DeyinSettings {
  /** Bumped when the settings shape changes; SettingsStore migrates on load. */
  schemaVersion: number;
  theme: "dark" | "light" | "system" | "warm" | "obsidian" | "reference";
  /** Interface accent id (overrides --color-accent via :root[data-accent]). */
  themeAccent: string;
  language: string;
  fontSize: number;
  autoUpdate: boolean;
  telemetry: boolean;
  browserControlEnabled: boolean;
  /** OS-level computer use (Windows). */
  computerUseEnabled: boolean;
  /** Days to retain local computer-use screenshots (default 7). */
  computerUseScreenshotRetentionDays: number;
  /** Show the on-screen "Deyin is controlling your computer" overlay while computer use runs. */
  computerUseOverlay: boolean;
  /** Drive the user's real Chrome through the Deyin extension (opt-in). */
  chromeControlEnabled: boolean;
  /**
   * Where agent-owned Chrome tabs live: a background tab group in the user's
   * window ("group"), or a separate unfocused window ("window").
   */
  chromeTabStrategy: "group" | "window";
  defaultModel: string | null;
  /**
   * Per-phase model overrides: role -> "providerId::modelId" (a bare "modelId"
   * keeps the session's provider). Roles are "plan", "implement", "ask",
   * "delivery" and "tool"; anything left out uses the session's own model.
   */
  roleModels: Record<string, string>;
  /**
   * Conductor: which external agent the user prefers for each pipeline role
   * (role -> agent id, e.g. plan -> "claude"). Holds only explicit choices; a
   * role left out uses the built-in default while that agent is installed.
   */
  conductorRolePreferences: Partial<Record<ConductorRole, string>>;
  /** Per-subagent model overrides: subagent name -> "providerId::modelId". */
  subagentModels: Record<string, string>;
  /** Per-subagent reasoning-effort overrides: name -> "low" | "medium" | "high". */
  subagentEfforts: Record<string, string>;
  /** Per-model reasoning mode: "providerId::modelId" -> off | low | medium | high. */
  modelEfforts: Record<string, string>;
  /** Per-model image generation tuning: "providerId::modelId" -> diffusion params. */
  imageModelParams: Record<string, ImageModelParams>;
  /** Per-model video generation tuning: "providerId::modelId" -> Agnes-style params. */
  videoModelParams: Record<string, VideoModelParams>;
  /** Default step cap for subagent runs (frontmatter max_steps overrides). */
  subagentMaxSteps: number;
 /**
 * Step cap for main agent runs (request + tool execution rounds). null runs
 * unlimited — the loop only stops when the model stops calling tools. The
 * settings UI presents this as "Step limit: 40 / 60 / … / Unlimited".
 */
 agentMaxSteps: number | null;
  /** Max subagent runs executing in parallel (1-32). */
  subagentConcurrency: number;
  approvalMode: ApprovalMode;
  /** Reasoning ("thinking") requested from models that support it. */
  thinking: boolean;
  /** Set when the user skips Openference sign-in ("Use API key"); signing out resets it. */
  welcomeDismissed: boolean;
  codeThemeLight: string;
  codeThemeDark: string;
  showLineNumbers: boolean;
  wrapLongLines: boolean;
  codeFontSize: number;
  /** "agent" runs the tool-calling loop; "chat" is the plain text stream fallback. */
  agentMode: "agent" | "chat";
  /** Which product's shell the app reopens in. Restored on launch; switched from the logo menu. */
  activeProduct: ProductId;
  /** Shell id from EnvInfo.shells new terminals default to; null = host default. */
  defaultShell: string | null;
  terminalFontSize: number;
  terminalScrollback: number;
  /** Shape of the terminal caret. */
  terminalCursorStyle: "bar" | "block" | "underline";
  /** Copy a terminal selection to the clipboard as soon as it is made. */
  terminalCopyOnSelect: boolean;
  /** Open the terminal panel when the agent first runs a shell command. Off by default. */
  revealTerminalOnAgentCommand: boolean;
  /** Live local semantic indexing of the workspace. */
  indexingEnabled: boolean;
  onboard: OnboardProgress;
  /** Keep scheduler alive in the tray when all windows are closed. */
  keepRunningInBackground: boolean;
  /** Run a missed cron slot once on startup when the app was closed for it. */
  automationsCatchUp: boolean;
  /** Tier-2: load semantic optimization plugin. */
  optimizationPluginEnabled: boolean;
  /** Background memory (remember/forget + automatic recall). */
  memoryEnabled: boolean;
  /** Let Bots sign in with logins kept in 1Password (through its `op` command), asking the person each time. */
  vaultOnePassword: boolean;
  /** Route write/edit/delete through the user review queue. */
  reviewMode: "off" | "on";
 /**
   * When the user asks for a picture on a text-only model, route the message to
   * an image model automatically instead of letting the chat model refuse.
   */
  autoImageGeneration: boolean;
  /** When the user asks for a video on a text model, route to a video model automatically. */
  autoVideoGeneration: boolean;
  /** Last version whose What's New modal was shown. */
  whatsNewSeenVersion: string | null;
}

/* Automations ------------------------------------------------------------- */

export type AutomationTarget =
  | { kind: "local"; workspacePath: string }
  /** `distro` is a WSL distro name as listed by `EnvInfo.wslDistros`. */
  | { kind: "wsl"; distro: string; workspacePath: string }
  | { kind: "ssh"; hostId: string; workspacePath: string };

export type AutomationTrigger =
  | { kind: "cron"; expression: string }
  /** One-shot: fires once at `at` (unix ms); the automation is "ended" after that. */
  | { kind: "once"; at: number }
  | { kind: "manual" };

/**
 * What the run actually executes. A raw prompt, or a reference to a capability
 * already discovered by the registry — skills and subagents resolve by name at
 * run time, so editing the SKILL.md changes what the automation does.
 */
export type AutomationPayload =
  | { kind: "prompt"; prompt: string }
  | { kind: "skill"; skill: string; input?: string }
  | { kind: "subagent"; subagent: string; input?: string };

/**
 * Hard bounds on one unattended run. The runner aborts a run that exceeds the
 * wall clock or goes quiet, and the agent loop stops at the step budget, so a
 * stuck run can neither hold the schedule hostage nor run unbounded.
 */
export interface AutomationLimits {
  /** Wall-clock budget for the whole run. */
  maxMinutes: number;
  /** Abort when no event (text, tool call or tool result) arrives for this long. */
  idleMinutes: number;
  /** Tool-round budget. Replaces the app-wide "unlimited" default for unattended runs. */
  maxSteps: number;
}

/** A shared resource that only one run may use at a time. */
export type AutomationResource = "browser";

/** What a run cannot do without; checked before the model is called. */
export interface AutomationRequirements {
  /** Tool-name globs (`*` is the only wildcard), e.g. `mcp__browser__*`. */
  tools?: string[];
  /** Resources the run holds exclusively, so two runs never fight over one Chrome. */
  exclusive?: AutomationResource[];
}

/** What an unattended run may do beyond the default deny. */
export interface AutomationConsent {
  /** Hosts (and their subdomains) that browser tools may navigate to. */
  browserOrigins: string[];
}

/**
 * Why a run could not do its job. `login-required`, `captcha`, `account-warning`,
 * `approval-required` (a site the automation has no consent for) and `stopped`
 * (the user switched the tool off) need a person; the rest may clear on their own.
 */
export type AutomationBlockerKind =
  | "login-required"
  | "captcha"
  | "account-warning"
  | "approval-required"
  | "stopped"
  | "rate-limit"
  | "tool-missing"
  | "mcp"
  | "auth"
  | "other";

export interface AutomationBlocker {
  kind: AutomationBlockerKind;
  detail: string;
}

/**
 * How a run ended, as reported by the run itself (or inferred by the runner).
 * `unreported` is a run whose agent loop finished without calling
 * `automation_report`; it is never a streak-breaking failure on its own.
 */
export type AutomationOutcome = "success" | "idle" | "blocked" | "failed" | "unreported";

/** One automatic edit of an automation's learned rules, kept so it can be reverted. */
export interface LearnedRevision {
  id: string;
  at: number;
  /** The failed run that triggered the patch. */
  runId: string;
  /** Failure signature this patch targets (outcome + last failing tool + error category). */
  signature: string;
  rationale: string;
  added: string[];
  removed: string[];
  /** The rules as they were before this patch. */
  previousRules: string[];
  /** Failures in a row at the time of the patch; the probation baseline. */
  baselineFailures: number;
  status: "probation" | "kept" | "reverted";
  resolvedAt?: number;
  note?: string;
}

/** Runner-maintained state; never part of what the user edits. */
export interface AutomationHealth {
  consecutiveFailures: number;
  /** Runs in a row whose agent finished without reporting an outcome. */
  consecutiveUnreported?: number;
  lastOutcome?: AutomationOutcome;
  lastSuccessAt?: number;
  pausedAt?: number;
  pausedReason?: string;
  pausedKind?: AutomationBlockerKind | "failures";
  /** Unix ms of the next cheap resume probe; absent when none is due. */
  nextProbeAt?: number;
  probeAttempts?: number;
  /** Failure signature -> unix ms of the last automatic patch for it. */
  healedAt?: Record<string, number>;
  /** Signatures the healer gave up on after a patch made things worse. */
  unhealable?: string[];
}

export interface Automation {
  id: string;
  /** Set when a Bot owns this automation (a routine): it runs as that Bot, in the Bot's own folder. */
  botId?: string;
  name: string;
  description?: string;
  enabled: boolean;
  payload: AutomationPayload;
  trigger: AutomationTrigger;
  target: AutomationTarget;
  model: string;
  providerId: string;
  createdAt: number;
  updatedAt: number;
  /** Unix ms of last successful scheduled slot (for catch-up). */
  lastScheduledAt?: number;
  /** Run bounds; the defaults apply to any field left out. */
  limits?: Partial<AutomationLimits>;
  requires?: AutomationRequirements;
  consent?: AutomationConsent;
  /** Let the healer add learned rules after failures. On unless set to false. */
  autoHeal?: boolean;
  /** Healer-owned, lower priority than the payload; bounded in count and length. */
  learnedRules?: string[];
  learnedRevisions?: LearnedRevision[];
  health?: AutomationHealth;
}

export type AutomationRunStatus = "queued" | "running" | "completed" | "failed" | "aborted";

/** Counters kept outside the event log, so eviction never loses them. */
export interface AutomationRunSummary {
  durationMs?: number;
  steps: number;
  toolCalls: Record<string, number>;
  toolErrors: number;
  lastTool?: string;
  lastError?: string;
}

export interface AutomationRun {
  id: string;
  automationId: string;
  status: AutomationRunStatus;
  startedAt: number;
  finishedAt?: number;
  reason?: string;
  finalText?: string;
  outcome?: AutomationOutcome;
  blocker?: AutomationBlocker;
  /** URLs or paths the run reports having produced (a post URL, a saved file). */
  artifacts?: string[];
  summary?: AutomationRunSummary;
  events: AgentUiEvent[];
}

export type SshAuthMethod = "privateKey" | "password";

/** Persisted SSH host metadata; secrets stored as cipher fields. */
export interface StoredSshHost {
  id: string;
  label: string;
  host: string;
  port: number;
  username: string;
  authMethod: SshAuthMethod;
  keyCipher?: string;
  passphraseCipher?: string;
  passwordCipher?: string;
  knownHostFingerprint?: string;
}

/** SSH host as exposed to the renderer (no secret values). */
export interface SshHostInfo {
  id: string;
  label: string;
  host: string;
  port: number;
  username: string;
  authMethod: SshAuthMethod;
  hasKey: boolean;
  hasPassword: boolean;
  knownHostFingerprint?: string;
}

export interface SshHostInput {
  label: string;
  host: string;
  port?: number;
  username: string;
  authMethod: SshAuthMethod;
}

export interface SshHostCredentials {
  privateKey?: string;
  passphrase?: string;
  password?: string;
}

export interface SshTestResult {
  ok: boolean;
  message: string;
  nodeVersion?: string;
  deyinVersion?: string;
  /** Set on first connect when no fingerprint is pinned yet. */
  hostFingerprint?: string;
}

export interface AutomationInfo extends Automation {
  lastRun?: AutomationRun;
  /** Unix ms of the next scheduled run; absent for manual, paused or ended automations. */
  nextRunAt?: number;
  /** Set for a routine of a Bot that lives on a server: whether the server starts it on schedule. */
  server?: RoutineServerView;
}

/* Capabilities (plugins / skills / subagents / MCP / commands / hooks) ----- */

export type CapabilityKind = "plugin" | "skill" | "subagent" | "mcp" | "command" | "hook";

export interface CapabilityItem {
  id: string;
  kind: CapabilityKind;
  name: string;
  description: string;
  enabled: boolean;
  version?: string;
  /** Where it comes from: "built-in", "user", "workspace", or "plugin:<name>". */
  source?: string;
  /** Definition file on disk, when the capability is file-backed. */
  path?: string;
  /** Extra transport/command detail (MCP servers, hook commands). */
  detail?: string;
  /** Subagents: settings override "providerId::modelId" (undefined = inherit). */
  model?: string;
  /** Subagents: the model actually used (override ?? frontmatter ?? inherit). */
  effectiveModel?: string;
}

/* MCP servers ---------------------------------------------------------------- */

export type McpTransport = "stdio" | "sse" | "http";

/** One MCP server as shown in settings (merged from config files and built-ins). */
export interface McpServerEntry {
  id: string;
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  enabled: boolean;
  /** "built-in", "user", "workspace" or "plugin:<name>". */
  source: string;
  /** Config file that defines the server, when file-backed. */
  path?: string;
}

export interface McpTestResult {
  ok: boolean;
  toolCount?: number;
  tools?: string[];
  message?: string;
}

/** User-supplied definition for a custom MCP server (written to ~/.deyin/mcp.json). */
export interface McpServerInput {
  name: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
}

/* Plugins -------------------------------------------------------------------- */

/** An installed plugin (unpacked under <userData>/plugins/<name>). */
export interface PluginInfo {
  name: string;
  description?: string;
  version?: string;
  /** Install origin, e.g. "github:owner/repo" or "local". */
  source: string;
  enabled: boolean;
  installedAt?: string;
  /** Count of each component kind the plugin contributes. */
  components: { skills: number; commands: number; subagents: number; mcpServers: number; hooks: number };
  /** Secret variable names the plugin declares (values stored encrypted). */
  variables?: string[];
  /** Marketplace card metadata from the plugin manifest. */
  interface?: {
    displayName: string;
    shortDescription: string;
    longDescription?: string;
    category?: string;
    capabilities?: Array<"Interactive" | "Read" | "Write">;
    brandColor?: string;
    defaultPrompt?: string[];
    logo?: string;
  };
  bundled?: boolean;
  /** Which bundled host module this plugin fronts (browser/chrome/computer-use/...). */
  hostModule?: "computer-use" | "browser" | "chrome" | "visualize" | "security";
  platform?: string;
}

/** One entry of the DeYinAI/registry catalog. */
export interface PluginCatalogEntry {
  name: string;
  description: string;
  /** "owner/repo" or a full GitHub URL. */
  repo: string;
  version?: string;
  kind?: "plugin" | "skill" | "mcp";
  /** Optional marketplace card metadata (shown before install). */
  interface?: {
    displayName?: string;
    category?: string;
    brandColor?: string;
    logo?: string;
  };
}

/* Indexing ------------------------------------------------------------------- */

export interface IndexStatus {
  state: "disabled" | "no-workspace" | "scanning" | "indexing" | "ready" | "error";
  root: string | null;
  files: number;
  chunks: number;
  /** ISO timestamp of the last completed sync. */
  lastSync: string | null;
  progress?: { done: number; total: number };
  /** Embedding backend in use, e.g. "hash-v1" or an ONNX model id. */
  model: string;
  watching: boolean;
  error?: string;
}

export interface IndexSearchHit {
  path: string;
  startLine: number;
  endLine: number;
  score: number;
  preview: string;
}

/* @ context attachments ------------------------------------------------------ */

/** A user-picked @ attachment in the composer (absolute or workspace-relative). */
export interface ContextRef {
  path: string;
  kind: "file" | "folder";
}

/** One hit from the @ mention fuzzy path search. */
export interface ContextSearchHit {
  path: string;
  kind: "file" | "folder";
  label: string;
}

/** A resolved @ attachment with (possibly truncated) text content. */
export interface ResolvedContextFile {
  path: string;
  kind: "file" | "folder";
  content: string;
  truncated?: boolean;
}

/* Agent sessions (desktop runtime) -------------------------------------------- */

export interface AgentTodoItem {
  id: string;
  content: string;
  status: AgentTodoStatus;
  /** Delivery mode: how to verify this step. */
  acceptanceCriteria?: string;
  /** Delivery mode: set by complete_step sign-off. */
  signedOff?: boolean;
  signOffNotes?: string;
}

/** Context Usage category ids (mirrors agent-core context-usage). */
export type ContextCategoryId =
  | "system"
  | "tools"
  | "rules"
  | "skills"
  | "mcp"
  | "subagents"
  | "conversation";

export interface ContextUsageCategory {
  id: ContextCategoryId;
  label: string;
  tokens: number;
}

/** Live context-window fill estimate for the active thread. */
export interface ContextUsageSnapshot {
  contextLength: number;
  usedTokens: number;
  percent: number;
  categories: ContextUsageCategory[];
  wire?: { originalTokens: number; compressedTokens: number };
  cached?: boolean;
  /** Live prefix-cache diagnostics merged in from optimization events. */
  cache?: {
    hitRate: number;
    sessionHit: number;
    sessionMiss: number;
    prefixChanged?: boolean;
    changeReasons?: Array<"system" | "tools" | "prune" | "fold" | "overflow">;
  };
}

/** Renderer-facing events streamed from the main-process agent runtime. */
export type AgentUiEvent =
 /** A new loop step (one model request) begins; stamped onto the rows it produces so they group. */
 | { type: "step-start"; step: number }
 | { type: "text-delta"; delta: string }
 | { type: "reasoning-delta"; delta: string }
  | { type: "tool-start"; callId: string; name: string; summary: string; cwd?: string }
  | { type: "tool-delta"; callId: string; delta: string }
  | { type: "tool-end"; callId: string; name: string; summary: string; result: string; ok: boolean; denied?: boolean; cwd?: string }
 | { type: "file-change"; path: string; before: string; after: string }
 | { type: "todos"; todos: AgentTodoItem[] }
 | { type: "usage"; totalTokens: number; promptTokens?: number; completionTokens?: number; cachedPromptTokens?: number }
 | { type: "context-snapshot"; snapshot: ContextUsageSnapshot }
 | {
     type: "optimization";
     originalInputTokens: number;
     compressedInputTokens: number;
     compressionRatio: number;
     cachedPromptTokens: number;
     toolCacheHits: number;
     toolCacheMisses: number;
     responseCacheHits: number;
     responseCacheMisses: number;
     estimatedCostSavingsUsd: number;
     /** Per-turn cache diagnostics (omitted when the tracker has no data yet). */
     sessionCacheHit?: number;
     sessionCacheMiss?: number;
     cacheHitRate?: number;
     prefixChanged?: boolean;
     changeReasons?: Array<"system" | "tools" | "prune" | "fold" | "overflow">;
   }
 | {
     type: "permission-request";
     requestId: string;
     toolName: string;
     summary: string;
     /** Why a person is being asked, in a sentence. Set for a Bot, whose rules decide what needs a yes. */
     reason?: string;
     /** "Always allow" is kept for the Bot from now on, not just for this conversation. */
     saved?: boolean;
   }
 | {
     /** A Bot asks for something it was not given (a code, a password for a site not in the Vault). Answered with `agent.answerSecureForm`; what is typed never comes back through events. */
     type: "secure-form-request";
     requestId: string;
     form: SecureFormRequest;
   }
 | {
     type: "mcp-auth-needed";
     requestId: string;
     moduleId: string;
     serverName: string;
     message?: string;
   }
 | {
     type: "question-request";
     requestId: string;
     title?: string;
     questions: Array<{
       id: string;
       prompt: string;
       allow_multiple?: boolean;
       options: Array<{ id: string; label: string; description?: string; recommended?: boolean }>;
     }>;
   }
 | {
     type: "plan-created";
     name: string;
     overview?: string;
     plan: string;
     filePath?: string;
   }
 | {
     type: "page-created";
     title: string;
     fileName: string;
     filePath?: string;
     preview?: string;
   }
 | { type: "mode-changed"; mode: ChatMode; previousMode?: ChatMode; reminder?: string }
 /** A step ran on a different model than the previous one (per-phase routing). */
 | { type: "model-routed"; step: number; role: string; model: string; providerId?: string }
 | { type: "subagent-start"; id: string; name: string; prompt: string }
 | { type: "subagent-progress"; id: string; line: string }
 /** `summary` is the one-line card tail; `report` carries the body the Agent panel renders. */
 | { type: "subagent-end"; id: string; name: string; ok: boolean; ms?: number; summary?: string; report?: string }
 /** Announces the persistent agent PTY so the renderer can attach an Agent tab. */
 | { type: "shell-session"; terminalId: string; label: string }
 | { type: "pending-change"; change: PendingChange }
 | { type: "pending-change-resolved"; changeId: string; threadId: string; status: "approved" | "rejected" }
 | { type: "goal-updated"; goal: ThreadGoal | null }
 | {
     type: "compaction";
     /**
      * `notice` crossed the pressure line but changed nothing (the prefix, and
      * with it the provider cache, is intact); `prune` shrank stale tool output
      * in place; `fold` replaced history with a summary; `fold-failed` means a
      * paid fold came back unusable and retries are receipt-gated;
      * `exhausted` means the transcript cannot be reduced further and
      * auto-compaction stood down.
      */
     kind: "notice" | "prune" | "fold" | "fold-failed" | "exhausted";
     trigger: "pressure" | "context-overflow" | "manual";
     truncatedToolResults: number;
     truncatedToolArgs: number;
     droppedMessages: number;
     reclaimedTokens: number;
     /** Fraction of the context window in use when the pass ran. */
     ratio: number;
     /** The structured briefing, when this was a fold. */
     summary?: string;
   }
 | { type: "evidence-gate"; code: string; message: string; toolName?: string }
 /**
  * The model connection dropped mid-response and the host is replaying the same
  * step. Whatever text streamed for the failed attempt is void: the retry
  * re-streams the whole response, so the renderer discards its live buffers
  * rather than showing the answer twice.
  */
 | { type: "stream-retry"; attempt: number; maxAttempts: number; reason: string; delayMs: number }
 | {
     type: "evidence-sign-off";
     stepId: string;
     verificationCommand: string;
     diffSummary: string;
     reviewNotes?: string;
   }
 | { type: "done"; reason: "completed" | "max-steps" | "aborted"; finalText: string; stats?: RunRequestStats }
 | { type: "error"; message: string };

export interface AgentEventEnvelope {
  threadId: string;
  /** When set, must match the renderer's active run for this thread or the event is dropped. */
  runId?: string;
  event: AgentUiEvent;
}

/** Image attached to an agent run's user message (base64, no data: prefix). */
export interface AgentImageInput {
  mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  base64: string;
}

export interface AgentStartOptions {
  threadId: string;
  prompt: string;
  providerId: string;
  model: string;
  thinking: boolean;
  /** Reasoning effort when the model supports it; omitted when unset. */
  effort?: "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
  approvalMode: ApprovalMode;
  /** Composer mode: agent (build), plan (read-only research) or ask (read-only Q&A). */
  mode: ChatMode;
  /**
   * Run as this Deyin Bot: its persona joins the system prompt, its memory replaces the workspace's,
   * and it works in its own data directory instead of the open project.
   */
  botId?: string;
  /** Prior plain-text turns used to rebuild context after a restart. */
  history: { role: "user" | "assistant"; content: string }[];
  /** Seed the agent loop's todo list (e.g. plan todos handed to Build). */
  initialTodos?: AgentTodoItem[];
  /** Active goal text; drives the reviewer-based goal loop. */
  goalText?: string;
  /** Goal instance id, so a continuation from a replaced goal is not applied. */
  goalId?: string;
  /** Round budget for the goal loop. */
  goalMaxRounds?: number;
  /** `goalText` is what the user typed: restate it as a checkable objective before this run starts. */
  goalRewrite?: boolean;
  /** Images attached to this run's user message (vision). */
  images?: AgentImageInput[];
  /** Text-to-image model ids from the catalog, for the generate_image tool. */
  imageModels?: string[];
  /**
   * Chat model ids that return pictures inside their completion. The run asks
   * for image output when the selected model is one of these.
   */
  imageChatModels?: string[];
  /** Must match the renderer's active run id so stale events are ignored after stop/restart. */
  runId?: string;
  /** Model context window (tokens); web client supplies this, desktop resolves server-side. */
  contextLength?: number;
  /** Capability ids the user disabled in settings (skill:, command:, subagent:, …). */
  disabledCaps?: string[];
 /**
 * Step cap for the run (request + tool execution rounds), from the user's
 * step-limit setting. null = unlimited; omitted = loop default (40).
 */
 maxSteps?: number | null;
}

/* Model providers ---------------------------------------------------------- */

export interface ProviderModel {
  id: string;
  name: string;
  contextLength?: number;
  /** Declared output-token ceiling, when the catalog publishes one (`max_output_tokens`). */
  maxOutputTokens?: number;
  /** Accepts image inputs: true/false when known, undefined when the catalog does not say (API decides). */
  vision?: boolean;
  /** "image" models generate pictures; "video" models use POST /v1/videos. */
  kind?: "chat" | "image" | "video";
  /**
   * Chat model that can return generated images inside its completion
   * (Gemini flash-image / nano-banana). Streams like any chat model; the picture
   * arrives attached to the assistant message.
   */
  imageOutput?: boolean;
  /** Per-model reasoning effort options from the provider catalog. */
  reasoning?: ModelReasoningMeta;
}

export type ProviderApiFormat = "chat-completions" | "responses" | "anthropic";

export interface ProviderInfo {
  id: string;
  name: string;
  kind: "primary" | "custom";
  status: "connected" | "not-connected";
  enabled: boolean;
  baseUrl?: string;
  apiFormat: ProviderApiFormat;
  /**
   * Anthropic-compatible gateways that authenticate with `Authorization: Bearer`
   * instead of `x-api-key` (MiniMax Global, Vercel AI Gateway, ...). Ignored for
   * non-anthropic formats.
   */
  authHeader?: boolean;
  /** True when an API key is stored for this provider (the key itself is never listed). */
  hasKey: boolean;
  connectionModes: string[];
  activeMode: string;
  /** Model list: fetched from the provider's /models endpoint, or user-managed for custom providers. */
  models: ProviderModel[];
  /** Model ids the user switched off; they stay hidden from pickers but re-fetch keeps them. */
  disabledModels: string[];
  /** Epoch ms of the last successful /models fetch; drives the 1-week cache. */
  modelsFetchedAt?: number;
  /** Curated built-in preset (DeepSeek, OpenAI, ...) rather than user-added. */
  preset?: boolean;
  /** Local inference endpoint (Ollama): works without an API key. */
  local?: boolean;
}

export interface ProviderPatch {
  name?: string;
  baseUrl?: string;
  apiFormat?: ProviderApiFormat;
  authHeader?: boolean;
  enabled?: boolean;
  activeMode?: string;
  models?: ProviderModel[];
  disabledModels?: string[];
}

export interface ProviderTestResult {
  ok: boolean;
  status?: number;
  modelCount?: number;
  message?: string;
}

/* Search -------------------------------------------------------------------- */

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/* Usage statistics ---------------------------------------------------------- */

export interface UsageEvent {
  model: string;
  tokens: number;
  /** Marks the first message of a fresh session. */
  newSession?: boolean;
}

export interface UsageDay {
  /** YYYY-MM-DD */
  date: string;
  byModel: Record<string, number>;
  messages: number;
  sessions: number;
}

export interface UsageStats {
  totalTokens: number;
  sessions: number;
  messages: number;
  activeDays: number;
  currentStreak: number;
  favoriteModel: { id: string; share: number } | null;
  /** Ascending by date; at most the trailing ~180 days. */
  days: UsageDay[];
}

/** Server-side account usage reported by Openference (GET {issuer}/api/user/me). */
export interface AccountUsage {
  planName: string | null;
  todayRequests: number;
  weekRequests: number;
  weekTokens: number;
  totalRequests: number;
  totalTokens: number;
  /** Raw request count inside the plan's current rolling window. */
  windowRequests: number;
  /** Quota consumed in requests'-worth (after per-model multipliers). This —
   *  not the raw request count — is what the plan limits are enforced against,
   *  so allowance meters must divide these by the matching limit. */
  weekQuotaUsed: number;
  windowQuotaUsed: number;
  /** Weekly plan limits; null when the plan does not define them. */
  requestsPerWeek: number | null;
  tokensPerWeek: number | null;
  /** Rolling-window plan limit (e.g. 250 requests per 5 hours); null when the
   *  plan defines no window limit. */
  requestsPerWindow: number | null;
  windowHours: number | null;
  /** ISO timestamp of the next weekly quota reset, when reported. */
  weeklyResetAt: string | null;
  /** ISO timestamp when the current rolling window slot ends, when reported. */
  windowResetAt: string | null;
  /** Prepaid credit balance in USD, when reported. */
  creditsUsd: number | null;
  /** Identity context, present only when the server reports it. */
  identity?: ServerIdentity | null;
}

/* Identity & access --------------------------------------------------------- */

/** Identity context reported by the Openference account API. Every field is
 *  server-owned; clients must display "not reported" states rather than
 *  inventing values when this is absent. */
export interface ServerIdentity {
  tenant: string | null;
  org: string | null;
  role: string | null;
  policies: string[];
}

/** Everything the Identity & Access page renders, assembled by the host from
 *  live sources (OAuth session, environment, account API, local stores). */
export interface IdentityInfo {
  /** Signed-in Openference profile; null when signed out. */
  member: UserProfile | null;
  /** Plan name from the account snapshot, when reported. */
  plan: string | null;
  /** Active workspace folder name; null for the default chat-only project. */
  workspaceName: string | null;
  workspaceRoot: string | null;
  /** This workstation's hostname. */
  device: string;
  platform: string;
  arch: string;
  version: string;
  /** Stable workspace fingerprint, truncated for display ("d4e9…c731"). */
  fingerprint: string;
  /** Full fingerprint hex; used for sync/diagnostics, not display. */
  fingerprintFull: string;
  oauthIssuer: string;
  apiBaseUrl: string;
  /** ISO timestamp of the last successful identity sync; null when never. */
  lastSyncedAt: string | null;
  /** Server-reported identity context; null when the server does not send one. */
  server: ServerIdentity | null;
  /** Count of secret values stored locally (provider keys + plugin variables). */
  localSecrets: number;
}

export interface IdentitySyncResult {
  ok: boolean;
  /** ISO timestamp persisted locally after a successful sync. */
  syncedAt: string | null;
  message?: string;
}

/* Diagnostics ---------------------------------------------------------------- */

/** What the client POSTs to {issuer}/api/diagnostics. Everything sensitive is
 *  stripped or hashed before upload — see redact.ts. */
export interface DiagnosticsPayload {
  reportId: string;
  createdAt: string;
  appVersion: string;
  platform: string;
  arch: string;
  /** Workspace fingerprint (pseudonymous; no paths or hostnames). */
  fingerprintFull: string;
  /** Anonymous install id shared with telemetry. */
  installId: string;
  env: { platform: string; arch: string; wsl2: boolean; defaultShell: string };
  /** Redacted settings snapshot (no secret material by construction). */
  settings: Record<string, unknown>;
  /** Tail of the app log, secret-scrubbed. */
  logTail: string;
  /** Anonymous usage counters; included only when telemetry is enabled. */
  usageStats?: { totalTokens: number; sessions: number; messages: number; activeDays: number };
  /** Free-text note from the user describing the problem. */
  note?: string;
}

export interface DiagnosticsResult {
  ok: boolean;
  /** Server-echoed (or locally assigned) report id the user can reference. */
  reportId?: string;
  sentAt?: string;
  message?: string;
}

/* Git ------------------------------------------------------------------------ */

/** Per-file change kind, derived from porcelain-v2 XY codes. */
export type GitFileStatus = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted" | "typechange";

/** One changed path in the working tree or index. */
export interface GitFileEntry {
  path: string;
  /** Previous path for renames/copies. */
  orig?: string;
  status: GitFileStatus;
  /** True when the change is in the index (staged side of the XY code). */
  staged: boolean;
}

/** Parsed `git status --porcelain=v2 --branch`. */
export interface GitStatus {
  branch: string | null;
  detached: boolean;
  upstream: string | null;
  ahead: number;
  behind: number;
  staged: GitFileEntry[];
  unstaged: GitFileEntry[];
  untracked: GitFileEntry[];
  conflicts: GitFileEntry[];
}

export interface GitBranch {
  /** Short name, e.g. "main" or "origin/main". */
  name: string;
  current: boolean;
  /** True for refs under refs/remotes. */
  remote: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
}

export interface GitRepoInfo {
  isRepo: boolean;
  /** Workspace root the info is for (null when not a repo). */
  root: string | null;
  branch: string | null;
  detached: boolean;
  ahead: number;
  behind: number;
  remotes: string[];
}

export interface GitCommit {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  authorEmail: string;
  /** ISO 8601 author date. */
  date: string;
  parents: string[];
}

/** A commit plus the files it changed (for the history viewer). */
export interface GitCommitDetail {
  commit: GitCommit;
  files: GitFileEntry[];
}

/** Before/after blobs for a single file, fed to the LCS diff renderer. */
export interface GitFileDiff {
  path: string;
  orig?: string;
  before: string;
  after: string;
  binary: boolean;
}

export interface GitStash {
  index: number;
  message: string;
  branch?: string;
}

export interface GitRemote {
  name: string;
  fetchUrl: string;
  pushUrl: string;
}

export interface GitBlameLine {
  line: number;
  hash: string;
  author: string;
  date: string;
  summary: string;
  content: string;
}

/** Lightweight result for mutating git ops (toast-friendly, no raw stderr structure). */
export interface GitResultLite {
  ok: boolean;
  message: string;
}

/** Context attachment types for @ mentions */
export interface ContextRef {
  path: string;
  kind: "file" | "folder";
}

export interface ContextSearchHit {
  path: string;
  kind: "file" | "folder";
  label: string;
}

export interface ResolvedContextFile {
  path: string;
  kind: "file" | "folder";
  content: string;
  truncated?: boolean;
}

/* External Agents & Conductor Orchestrator ----------------------------------- */

export type ExternalAgentType = "codex" | "claude" | "opencode" | "zcode" | "zed" | "cursor" | "custom";
export type ExternalAgentProtocol = "acp" | "headless-cli" | "interactive-pty" | "custom-script";

export interface ExternalAgentDescriptor {
  id: string;
  type: ExternalAgentType;
  name: string;
  binaryName: string;
  installed: boolean;
  version?: string;
  path?: string;
  protocol: ExternalAgentProtocol;
  authStatus: "authenticated" | "unauthenticated" | "unknown";
  authAccountName?: string;
  availableModels: string[];
  lastCheckedAt: number;
}

/**
 * What a pipeline stage is for. Advisory: it labels the stage and guides which
 * agent is offered for it (see `conductorRolePreferences`); the engine only ever runs
 * the stage's `agentId`.
 */
export type ConductorRole = "plan" | "code" | "review" | "test" | "design" | "docs" | "custom";

export interface WorkflowStageDefinition {
  id: string;
  name: string;
  /** Optional purpose tag; stages written before roles existed simply have none. */
  role?: ConductorRole;
  agentId: string;
  modelOverride?: string;
  systemPrompt?: string;
  userPromptTemplate: string;
  inputArtifacts?: string[];
  outputArtifactPatterns?: string[];
  worktree?: {
    isolate: boolean;
    branchNamePattern?: string;
  };
  watchdog?: {
    timeoutMs: number;
    stallThresholdMs: number;
    onStallAction: "alert-user" | "auto-nudge" | "retry-stage" | "fail-stage";
  };
}

export interface ConductorWorkflowDefinition {
  id: string;
  name: string;
  description?: string;
  stages: WorkflowStageDefinition[];
  schedule?: {
    enabled: boolean;
    cronExpression?: string;
    intervalMinutes?: number;
  };
  createdAt: number;
  updatedAt: number;
}

export type ConductorStageStatus = "queued" | "running" | "stalled" | "completed" | "failed" | "skipped" | "aborted";

export interface ConductorStageProgress {
  stageId: string;
  stageName: string;
  agentId: string;
  status: ConductorStageStatus;
  startedAt?: number;
  finishedAt?: number;
  elapsedMs: number;
  heartbeatCount: number;
  lastHeartbeatAt?: number;
  worktreePath?: string;
  branchName?: string;
  toolCallsCount: number;
  linesProduced: number;
  error?: string;
  outputSummary?: string;
}

export interface ConductorWorkflowRunState {
  runId: string;
  workflowId: string;
  workflowName: string;
  status: "idle" | "running" | "stalled" | "completed" | "failed" | "aborted";
  currentStageIndex: number;
  stages: ConductorStageProgress[];
  startedAt: number;
  finishedAt?: number;
  totalElapsedMs: number;
  error?: string;
}

export interface ConductorElicitationRequest {
  id: string;
  stageId: string;
  agentId: string;
  prompt: string;
  options?: Array<{ id: string; label: string }>;
  timeoutMs?: number;
}
