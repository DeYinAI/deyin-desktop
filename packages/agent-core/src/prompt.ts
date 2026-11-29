import { readFile, readdir, realpath } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { dirname, join, sep } from "node:path";
import type { AgentDefinition } from "./agents.js";
import { skillsPromptSection, type SkillDefinition } from "./capabilities/skills.js";
import type { SystemPromptSections } from "./context-usage.js";
import { effectiveShell } from "./tools/bash.js";
import { formatProjectToolchainPrompt, type ProjectToolchainInfo } from "./project-detect.js";
export { detectProjectToolchain, formatProjectToolchainPrompt, type ProjectToolchainInfo } from "./project-detect.js";

const MAX_CONTEXT_FILE_CHARS = 20_000;
const MAX_PARENT_LEVELS = 5;
/** Nested @import expansion depth cap (Deyin-style instruction imports). */
const MAX_IMPORT_DEPTH = 5;

/** Instruction files recognized in a directory, normal first then .local variants (local wins). */
const INSTRUCTION_ORDER = [
  ".cursorrules",
  ".windsurfrules",
  "AGENTS.md",
  "CLAUDE.md",
  "DEYIN.md",
  "AGENTS.local.md",
  "CLAUDE.local.md",
  "DEYIN.local.md",
];

export interface ContextFile {
  path: string;
  content: string;
}

export interface LoadContextFilesOptions {
  /** Directory holding user-global instruction files (defaults to ~/.deyin). */
  userDir?: string;
}

export interface LoadContextFilesResult {
  files: ContextFile[];
  /** Import/precedence diagnostics (cycles, escapes, depth, missing imports). */
  diagnostics: string[];
}

/**
 * Load project + user instructions with Deyin-style layering and precedence
 * (later entries win):
 *
 *   1. user-global instruction files from `~/.deyin/` (lowest priority);
 *   2. instruction files (`AGENTS.md` / `CLAUDE.md` / `DEYIN.md` and their
 *      `.local.md` variants) walking from the farthest ancestor to cwd — deeper
 *      directories beat broader ones, and a `.local` variant beats normal files
 *      in the same directory;
 *   3. every markdown file in `<cwd>/.deyin/rules/` (highest priority).
 *
 * Standalone `@path` lines import another instruction file relative to the
 * importing file's directory (max 5 levels, no absolute paths, no parent or
 * symlink escapes, no cycles). Files whose expanded content is identical are
 * deduplicated, keeping the more specific (later) source.
 */
export async function loadContextFilesDetailed(
  cwd: string,
  opts: LoadContextFilesOptions = {},
): Promise<LoadContextFilesResult> {
  const diagnostics: string[] = [];
  const files: ContextFile[] = [];

  // 1) User-global instructions: ~/.deyin/{AGENTS,CLAUDE,DEYIN}(.local).md
  const userDir = opts.userDir ?? join(homedir(), ".deyin");
  files.push(...(await instructionFilesIn(userDir)));

  // 2) Workspace walk, farthest ancestor first so the nearest appears last.
  const dirs: string[] = [];
  let dir = cwd;
  for (let i = 0; i < MAX_PARENT_LEVELS; i++) {
    dirs.push(dir);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  for (const d of dirs.reverse()) {
    files.push(...(await instructionFilesIn(d)));
  }

  // 2b) Copilot workspace instructions (.github/copilot-instructions.md)
  const copilotFile = join(cwd, ".github", "copilot-instructions.md");
  const copilotContent = await readOptional(copilotFile);
  if (copilotContent) files.push({ path: copilotFile, content: copilotContent });

  // 3) Project rules (.cursor/rules and .deyin/rules, supporting both .md and .mdc)
  const ruleDirs = [join(cwd, ".cursor", "rules"), join(cwd, ".deyin", "rules")];
  for (const rulesDir of ruleDirs) {
    try {
      const entries = await readdir(rulesDir, { withFileTypes: true });
      for (const entry of entries
        .filter((e) => e.isFile() && (e.name.endsWith(".md") || e.name.endsWith(".mdc")))
        .sort((a, b) => a.name.localeCompare(b.name))) {
        const path = join(rulesDir, entry.name);
        const raw = await readOptional(path);
        if (!raw) continue;
        const rule = parseRuleFrontmatter(raw);
        if (rule.alwaysApply === false) {
          diagnostics.push(`rule ${path} skipped (alwaysApply: false)`);
          continue;
        }
        if (rule.body.trim()) files.push({ path, content: rule.body });
      }
    } catch {
      // no rules dir
    }
  }

  // 4) Expand @imports per file.
  const expanded: ContextFile[] = [];
  for (const file of files) {
    const expandedFile = await expandImports(file, new Set(), diagnostics);
    if (expandedFile) expanded.push(expandedFile);
  }

  // 5) Dedup identical expanded content, keeping the more specific (later) source.
  const byContent = new Map<string, ContextFile>();
  for (const file of expanded) byContent.set(file.content, file);
  const deduped = [...byContent.values()];

  // Re-apply the per-file cap after expansion.
  return { files: deduped.map((f) => ({ ...f, content: f.content.slice(0, MAX_CONTEXT_FILE_CHARS) })), diagnostics };
}

/**
 * Split a rule file's leading `---` frontmatter from its body. The frontmatter is
 * metadata for the editor that wrote it (description, globs, alwaysApply), not
 * instructions, so it never reaches the prompt. Only an explicit
 * `alwaysApply: false` is reported, so rules without that key keep loading.
 */
function parseRuleFrontmatter(raw: string): { body: string; alwaysApply?: boolean } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(raw);
  if (!match) return { body: raw };
  const flag = /^alwaysApply:\s*(true|false)\s*$/im.exec(match[1]!);
  return {
    body: raw.slice(match[0].length),
    ...(flag ? { alwaysApply: flag[1]!.toLowerCase() === "true" } : {}),
  };
}

/** Convenience wrapper returning just the files (diagnostics dropped). */
export async function loadContextFiles(cwd: string, opts: LoadContextFilesOptions = {}): Promise<ContextFile[]> {
  return (await loadContextFilesDetailed(cwd, opts)).files;
}

/**
 * How long a cached instruction-file load stays fresh.
 *
 * Hosts rebuild the system prompt on every turn, so this walked five parent
 * levels x six filenames, plus the rules directory and every `@import`'s
 * realpath, before a hash guard usually threw the result away. Instruction files
 * change at human speed; re-reading them once per turn buys nothing.
 */
const CONTEXT_FILE_TTL_MS = 4_000;

const contextFileCache = new Map<string, { at: number; files: ContextFile[] }>();

/**
 * `loadContextFiles` with a short TTL, keyed on the directories it reads.
 *
 * Deliberately time-based rather than mtime-based: the set of files is itself
 * discovered by the walk, so there is no fixed list to stat, and a few seconds
 * of staleness on an AGENTS.md edit is not worth a second traversal to detect.
 * Callers that must see an edit immediately should use `loadContextFiles`.
 */
export async function loadContextFilesCached(
  cwd: string,
  opts: LoadContextFilesOptions = {},
): Promise<ContextFile[]> {
  const key = `${cwd}\u0000${opts.userDir ?? ""}`;
  const hit = contextFileCache.get(key);
  const now = Date.now();
  if (hit && now - hit.at < CONTEXT_FILE_TTL_MS) return hit.files;
  const files = await loadContextFiles(cwd, opts);
  contextFileCache.set(key, { at: now, files });
  return files;
}

/** Drop cached instruction files (used by tests and by an explicit reload). */
export function clearContextFileCache(): void {
  contextFileCache.clear();
}

/** Read the recognized instruction files of one directory in precedence order. */
async function instructionFilesIn(dir: string): Promise<ContextFile[]> {
  const out: ContextFile[] = [];
  for (const base of INSTRUCTION_ORDER) {
    const path = join(dir, base);
    const content = await readOptional(path);
    if (content) out.push({ path, content });
  }
  return out;
}

/** Expand standalone `@path` import lines, confining imports to the file's directory. */
async function expandImports(file: ContextFile, stack: Set<string>, diagnostics: string[]): Promise<ContextFile | null> {
  const real = await realpathSafe(file.path);
  if (real && stack.has(real)) {
    diagnostics.push(`import cycle at ${file.path}`);
    return null;
  }
  if (real) stack.add(real);
  const lines = file.content.split("\n");
  const parts: string[] = [];
  for (const line of lines) {
    const match = /^\s*@(\S+)\s*$/.exec(line);
    if (!match) {
      parts.push(line);
      continue;
    }
    const ref = match[1]!;
    if (stack.size > MAX_IMPORT_DEPTH) {
      diagnostics.push(`import depth exceeded at ${file.path} (${ref})`);
      parts.push(line);
      continue;
    }
    if (ref.startsWith("/") || ref.includes("..")) {
      diagnostics.push(`import "${ref}" in ${file.path} rejected (absolute or parent escape)`);
      continue;
    }
    const dirReal = await realpathSafe(dirname(file.path));
    const target = join(dirname(file.path), ref);
    const targetReal = await realpathSafe(target);
    if (targetReal === null || dirReal === null) {
      diagnostics.push(`import "${ref}" in ${file.path}: file not found`);
      continue;
    }
    if (!targetReal.startsWith(dirReal + sep)) {
      diagnostics.push(`import "${ref}" in ${file.path} rejected (escapes its directory)`);
      continue;
    }
    const nested = await expandImports({ path: target, content: await readOptional(target) ?? "" }, stack, diagnostics);
    if (nested) parts.push(nested.content);
  }
  if (real) stack.delete(real);
  return { path: file.path, content: parts.join("\n") };
}

async function realpathSafe(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch {
    return null;
  }
}

async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

export interface SystemPromptOptions {
  cwd: string;
  agent: AgentDefinition;
  contextFiles?: ContextFile[];
  /** Discovered skills, advertised so the model can self-select them. */
  skills?: SkillDefinition[];
  /** Discovered project toolchain, commands, and scripts. */
  projectToolchain?: ProjectToolchainInfo | null;
}

export interface SystemPromptBuildResult extends SystemPromptSections {
  /** Full joined system prompt for messages[0].content. */
  content: string;
}

/** Assemble structured system-prompt parts for context accounting + the wire string. */
export function buildSystemPromptParts(opts: SystemPromptOptions): SystemPromptBuildResult {
  const systemParts: string[] = [];

  systemParts.push(
    "You are Deyin, an autonomous software engineering agent running in the user's terminal. You accomplish tasks by calling tools; you never pretend to have taken an action without the corresponding tool call.",
  );

  systemParts.push(opts.agent.prompt);

  systemParts.push(
    [
      "# Environment",
      `- Working directory: ${opts.cwd}`,
      `- Platform: ${platform()}`,
      `- Shell: ${effectiveShell(opts.cwd)} (the bash tool runs commands through this shell)`,
      `- Date: ${new Date().toDateString()}`,
    ].join("\n"),
  );

  if (opts.projectToolchain) {
    const toolchainSection = formatProjectToolchainPrompt(opts.projectToolchain);
    if (toolchainSection) systemParts.push(toolchainSection);
  }

  systemParts.push(
    [
      "# Tool rules",
      // The tool names are already in the tool schemas the provider receives;
      // repeating them here bought nothing and cost tokens in the cached prefix.
      "- You can use multiple tools in one response when they are independent. Prefer batching over serial text→one-tool→text turns — each turn re-sends the full context.",
      "- Do not narrate or probe with one shell command per turn when you can combine checks (chain them in a single command) or issue several tool calls together.",
      "- Reserve a new turn for work that truly depends on a prior tool result.",
      "- Think through the whole change before the first edit: read the relevant code, understand the surrounding context and its edge cases, and plan the full edit path. Editing before you understand the scope costs more tool calls than the reading would have.",
      "- Read files before editing them; edits must match the file content exactly.",
      "- When one file needs several changes, send them as a single edit call with the edits array rather than one call per change, and use replace_all for a rename that applies throughout.",
      "- Prefer edit over write for existing files; never truncate a file to avoid rewriting it.",
      "- Use bash for builds, tests, package managers, and for git operations that change state (add, commit, branch, push) — chain them into one call rather than one per step. The git_status/git_log/git_diff/git_blame tools are for reading. Commands run non-interactively; avoid anything that waits for input.",
      "- Do not re-read a file or re-run a command whose result is already in this conversation; identical results are elided and tell you nothing new.",
      "- For multi-step tasks, maintain a todo list with todo_write and keep it current.",
      "- Keep going until the request is completely resolved, then stop. Do not end your turn while work remains, and do not hand back a plan or a list of next steps for something you can do yourself.",
      "- If you say you are about to do something (\"Let me check…\", \"Now I'll run the tests\"), make that tool call in the same response. Never end a turn on a statement of intent.",
      "- When a build, test or check fails, diagnose and fix it rather than just reporting it, unless you are genuinely blocked (missing access or credentials, or a decision only the user can make).",
      "- When you are done, reply with a concise summary of what you did. Do not end your reply with a question unless you are genuinely blocked.",
    ].join("\n"),
  );

  const system = systemParts.join("\n\n");
  const skills = skillsPromptSection(opts.skills ?? []) ?? "";

  const ruleParts: string[] = [];
  for (const file of opts.contextFiles ?? []) {
    ruleParts.push(`# Instructions from ${file.path}\n${file.content}`);
  }
  const rules = ruleParts.join("\n\n");

  const content = [system, skills, rules].filter((s) => s.length > 0).join("\n\n");
  return { system, skills, rules, content };
}

/** Append sessionStart hook context into the rules bucket (and the joined content). */
export function appendHookContext(parts: SystemPromptBuildResult, hookLines: string[]): SystemPromptBuildResult {
  if (hookLines.length === 0) return parts;
  const block = `# Hook context\n${hookLines.join("\n")}`;
  const rules = parts.rules.length > 0 ? `${parts.rules}\n\n${block}` : block;
  const content = parts.content.length > 0 ? `${parts.content}\n\n${block}` : block;
  return { ...parts, rules, content };
}

/** Assemble the system prompt: identity, agent mode, environment, tool rules, skills, project context. */
export function buildSystemPrompt(opts: SystemPromptOptions): string {
  return buildSystemPromptParts(opts).content;
}
