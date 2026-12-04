import type { ConductorRolePreferences } from "@deyin/host-core/shared";

/** One tool invocation requested by the model (arguments is the raw JSON string). */
export interface AgentToolCall {
  id: string;
  name: string;
  arguments: string;
}

/** An image attached to a user message (base64, no data: prefix). */
export interface AgentImage {
  mediaType: "image/png" | "image/jpeg" | "image/webp" | "image/gif";
  base64: string;
}

/**
 * Transcript message. A superset of host-core's ChatMessage: assistant messages can
 * carry tool calls, and tool messages carry the result of one call.
 */
export type AgentMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string; images?: AgentImage[] }
  | { role: "assistant"; content: string; reasoning?: string; toolCalls?: AgentToolCall[] }
  | { role: "tool"; toolCallId: string; toolName: string; content: string };

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Provider prompt-cache hits (OpenAI cached_tokens / Anthropic cache_read). */
  cachedPromptTokens?: number;
}

/** JSON Schema for a tool's parameters (OpenAI function-calling format). */
export interface ToolSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
  [key: string]: unknown;
}

/** OpenAI wire format for a tool declaration. */
export interface WireTool {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: ToolSchema;
  };
}

export interface TodoItem {
  id: string;
  content: string;
  status: "pending" | "in_progress" | "completed" | "cancelled";
  /** Delivery mode: how to verify this step (required before mutations). */
  acceptanceCriteria?: string;
  /** Delivery mode: set by complete_step after verified sign-off. */
  signedOff?: boolean;
  signOffNotes?: string;
}

/** A workspace file mutation reported by the write/edit tools (drives diff UIs). */
export interface FileChange {
  path: string;
  /** Content before the change; empty string for newly created files. */
  before: string;
  after: string;
}

/** Host-injected persistent shell used by the bash tool when available. */
export interface ToolShell {
  run(
    command: string,
    opts: {
      cwd?: string;
      timeoutS: number;
      signal?: AbortSignal;
      onData?: (delta: string) => void;
      /** Extra environment for this command, over the shell's own; `null` removes. */
      env?: Readonly<Record<string, string | null>>;
    },
  ): Promise<{ output: string; exitCode: number | null }>;
}

/** Ambient state passed to every tool execution in one agent run. */
export interface ToolContext {
  /** Workspace root; all relative tool paths resolve against this. */
  cwd: string;
  signal?: AbortSignal;
  /** Shared todo list, rendered by the todo_write tool. */
  todos: TodoItem[];
  onTodosChanged?: (todos: TodoItem[]) => void;
  /** Fired by write/edit after a successful file mutation. */
  onFileChanged?: (change: FileChange) => void;
  /**
   * Optional host-backed persistent shell (PTY). When set, bash uses it instead
   * of a one-shot spawn so cwd/env persist and output can stream live.
   */
  shell?: ToolShell;
  /**
   * Environment changes for shell commands this run starts, applied over the process environment: a string sets a variable, `null`
   * removes it. Carries an unattended worker's credentials (a GitHub token, a git identity) without writing them to disk, and
   * lets the host keep its own secrets out of that worker's shell; never logged.
   */
  env?: Readonly<Record<string, string | null>>;
  /**
   * Per-call callback bound by the loop: tools that produce incremental output
   * (bash) call this to emit `tool-delta` events while still running.
   */
  onOutput?: (delta: string) => void;
  /** Host bridge for structured user-input tools (AskQuestion). */
  resolveInteraction?: (request: InteractionRequest) => Promise<string>;
  /** Fired when create_plan writes a plan artifact. */
  onPlanCreated?: (plan: PlanArtifact) => void;
  /** Host bridge for create_page (one-page website artifacts). */
  pageArtifact?: PageArtifactBridge;
  /** Fired when create_page writes a page artifact. */
  onPageCreated?: (page: PageArtifact) => void;
  /**
   * Directory where create_plan writes plan markdown. Defaults to
   * ~/.deyin/plans; sandboxed hosts override it to keep plans inside the
   * session workspace.
   */
  plansDir?: string;
  /** Host bridge for EnterPlanMode / ExitPlanMode / SwitchMode. */
  onModeChange?: (change: ModeChangeRequest) => Promise<string>;
  /** Skills discovered for this run (Skill tool). */
  skills?: DiscoveredSkill[];
  /** Session metadata for read_session_context. */
  sessionMeta?: ToolSessionMeta;
  /** Transcript snapshot for read_session_context (read-only). */
  messages?: readonly AgentMessage[];
  /**
   * Raw (pre-snip) tool results, so read_session_context can page the middle of
   * an oversized result back by the tool_call_id its snip marker names. The
   * loop fills this in; hosts may pass their own to retain across runs.
   */
  rawResults?: import("./raw-results.js").RawResultStore;
  /** Inter-agent messaging bus (SendMessage tool). */
  sendMessage?: (to: string, content: string) => Promise<string>;
  /** Poll a background shell task started earlier in this session. */
  pollBackgroundTask?: (taskId: string, blockUntilMs: number) => Promise<string>;
  /** Register a detached background shell task (bash with block_until_ms=0). */
  registerBackgroundTask?: (
    taskId: string,
    promise: Promise<{ output: string; exitCode: number | null }>,
  ) => void;
  /** Background-memory bridge (remember / forget / memory tools). */
  memory?: MemoryBridge;
  /**
   * Desktop review mode: route file mutations through the pending-review queue
   * instead of applying directly. Returns "rejected" when the user rejects.
   */
  applyFileChange?: (request: import("./tools/file-mutation.js").FileMutationRequest) => Promise<"applied" | "rejected">;
  /** Active goal text for report_goal_met (goal mode). */
  goalText?: string;
  /** Fired when the model reports goal status. */
  onGoalReport?: (report: { met: boolean; reason: string }) => void;
  /** Delivery mode: evidence ledger tracking mutations and verifications. */
  evidenceLedger?: import("./evidence/ledger.js").EvidenceLedger;
  /** Delivery mode: fired on each complete_step sign-off. */
  onEvidenceSignOff?: (signOff: {
    stepId: string;
    verificationCommand: string;
    diffSummary: string;
    reviewNotes?: string;
  }) => void;
  /** Host bridge for text-to-image generation (generate_image tool). */
  imageGen?: ImageGenBridge;
  /** Collect background job results (task is_background / fleet). */
  waitForJobs?: (jobIds: string[], blockUntilMs: number) => Promise<BackgroundJobResult[]>;
  /** Compiler/LSP diagnostics provider: fetches diagnostics for files or the workspace. */
  getDiagnostics?: (paths?: string[]) => Promise<DiagnosticItem[]>;
  /** Host bridge for external AI bot discovery (list_external_bots tool). */
  listExternalAgents?: (forceRefresh?: boolean) => Promise<any[]>;
  /** The user's explicit Conductor role -> agent choices (list_external_bots reports them per role). */
  getConductorRolePreferences?: () => ConductorRolePreferences;
  /** Host bridge for external AI bot execution (delegate_external_bot tool). */
  runExternalAgent?: (options: {
    agentId: string;
    prompt: string;
    cwd: string;
    model?: string;
    timeoutMs?: number;
    stallThresholdMs?: number;
    runId?: string;
    logBufferId?: string;
  }) => Promise<{ ok: boolean; error?: string; outputText: string; runId?: string }>;
  /** Host bridge for merging Conductor worktree branches (merge_conductor_diff tool). */
  mergeConductorBranch?: (cwd: string, branchName: string) => Promise<{ ok: boolean; message: string }>;
}

/** One compiler or language-server diagnostic item. */
export interface DiagnosticItem {
  path: string;
  line?: number;
  character?: number;
  severity: "error" | "warning" | "information" | "hint";
  message: string;
  source?: string;
}

/** One image the host generated and stored for the current thread. */
export interface GeneratedImageRef {
  /** Stored file name, embedded in the chat's inline-image directive. */
  file: string;
  /** Model that produced it (for the tool result summary). */
  model?: string;
  mediaType: string;
  /** Absolute path on disk, when the host stores images on a filesystem. */
  path?: string;
  /** Workspace path the image was copied to, when `saveTo` was requested. */
  savedTo?: string;
}

/** Host bridge over the provider's images endpoint plus the thread image store. */
export interface ImageGenBridge {
  generate(request: {
    prompt: string;
    model?: string;
    size?: string;
    n?: number;
    negativePrompt?: string;
    /**
     * Pictures to edit or use as reference: stored image file names from an
     * earlier generation, or workspace-relative paths. Routes the request to the
     * provider's image-edit endpoint.
     */
    inputImages?: string[];
    /** Workspace-relative path to also write the finished picture to. */
    saveTo?: string;
  }): Promise<GeneratedImageRef[]>;
  /**
   * Persist an image a chat model produced inside its own completion (Gemini
   * flash-image and friends). Hosts that cannot store images omit this, and the
   * loop keeps the text-only reply.
   */
  save?(image: { base64?: string; url?: string; mediaType?: string }): Promise<GeneratedImageRef>;
}

/** One collected background job result (wait tool). */
export interface BackgroundJobResult {
  id: string;
  label: string;
  status: string;
  result?: string;
  error?: string;
}

/** Host bridge over the durable memory store (remember/forget/memory tools). */
export interface MemoryBridge {
  create(input: import("@deyin/host-core").MemoryInput): import("@deyin/host-core").MemoryFact;
  read(ref: string): import("@deyin/host-core").MemoryFact | undefined;
  list(): import("@deyin/host-core").MemoryFact[];
  search(query: string, limit?: number): import("@deyin/host-core").MemoryRecallHit[];
  update(
    ref: string,
    patch: Partial<Pick<import("@deyin/host-core").MemoryFact, "title" | "description" | "type" | "scope" | "body">>,
    expectedRevision?: number,
  ): import("@deyin/host-core").MemoryFact;
  forget(ref: string): void;
  archived(): import("@deyin/host-core").MemoryFact[];
  recover(ref: string): import("@deyin/host-core").MemoryFact;
}

/** Coarse capability class used for default permissions. */
export type ToolPermissionTier = "read" | "write" | "execute" | "interaction";

export interface AskQuestionOption {
  id: string;
  label: string;
  /** One-line explanation of what picking this option means. */
  description?: string;
  /** Marks the option the model suggests; the UI badges it. */
  recommended?: boolean;
}

export interface AskQuestionItem {
  id: string;
  prompt: string;
  options: AskQuestionOption[];
  allow_multiple?: boolean;
}

/** Structured user-input requests (AskQuestion, etc.). */
export type InteractionRequest =
  | { type: "ask-question"; questions: AskQuestionItem[]; title?: string };

export interface ModeChangeRequest {
  target: "agent" | "plan" | "ask" | "delivery" | "conductor";
  previous?: "agent" | "plan" | "ask" | "delivery" | "conductor";
  userApproved?: boolean;
  explanation?: string;
  event: "enter" | "exit" | "switch";
}

export interface PlanArtifact {
  name: string;
  overview?: string;
  plan: string;
  filePath?: string;
  todos?: TodoItem[];
}

export interface PageArtifact {
  title: string;
  fileName: string;
  filePath?: string;
  html: string;
  preview?: string;
}

/** Host bridge for create_page — stores full HTML per thread. */
export interface PageArtifactBridge {
  write(request: {
    threadId: string;
    file: string;
    html: string;
    title?: string;
  }): Promise<{ fileName: string; filePath?: string; html: string }>;
}

export interface DiscoveredSkill {
  name: string;
  path: string;
  description?: string;
}

export interface ToolSessionMeta {
  threadId?: string;
  mode?: string;
  approvalMode?: string;
  model?: string;
  cwd?: string;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: ToolSchema;
  /** read tools are auto-allowed by default; write/execute default to "ask". */
  tier: ToolPermissionTier;
  /** One-line human summary of a call, shown in permission prompts and tool cards. */
  summarize(args: Record<string, unknown>): string;
  /**
   * Structured context for UI tool cards, resolved the same way execute() would.
   * Emitted on tool-start/tool-end so the renderer can show e.g. the working
   * directory a bash call runs in.
   */
  meta?(args: Record<string, unknown>, ctx: ToolContext): { cwd?: string };
  /**
   * How to snip an oversized result: which end carries the information. Omit to
   * take the default for this tool name (see `tool-result.ts`). Never reaches
   * the provider — it is host policy, not part of the schema.
   */
  snipHint?: { headChars: number; tailChars: number };
  /**
   * Never replace duplicate results of this tool with an omission pointer.
   * Used for state-bearing inspection tools (e.g. todo_read) where the agent
   * relies on the active content staying in immediate context across turns.
   */
  neverElide?: boolean;
  /** Returns the tool result text (fed back to the model as a role:"tool" message). */
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string>;
}

/** Thrown by the loop when no valid access token is available. */
export class AuthRequiredError extends Error {
  constructor(message = "Not signed in. Run `deyin login` first.") {
    super(message);
    this.name = "AuthRequiredError";
  }
}
