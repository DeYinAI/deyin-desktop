import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { DirectoryEntry, FileNode, WorkspaceLocation } from "../types.js";
import { readTextFile, readTree, writeTextFile } from "./files.js";
import { assertInsideRoot } from "./paths.js";
import type { HostBackend } from "./backend.js";

/** Join child name preserving the directory's separator style (avoids mixed \/ on forward-slash UNC paths). */
function joinPreservingSep(dir: string, name: string): string {
  if (dir.startsWith("//") || (dir.includes("/") && !dir.includes("\\"))) {
    const clean = dir.replace(/\/+$/, "");
    return clean ? `${clean}/${name}` : `/${name}`;
  }
  return join(dir, name);
}

/** Local disk workspace backed by node:fs. */
export class LocalHostBackend implements HostBackend {
  readonly location: WorkspaceLocation;
  readonly displayRoot: string;
  readonly isRemote = false;
  readonly readOnly = false;

  constructor(root: string) {
    this.location = { kind: "local", root };
    this.displayRoot = root;
  }

  execRoot(): string {
    return this.location.root;
  }

  async connect(): Promise<void> {
    let info;
    try {
      info = await stat(this.location.root);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") {
        throw new Error(`Folder not found: ${this.location.root}`, { cause: err });
      }
      if (code === "EACCES" || code === "EPERM") {
        throw new Error(`Permission denied: ${this.location.root}`, { cause: err });
      }
      throw err;
    }
    if (!info.isDirectory()) {
      throw new Error(`Path is not a folder: ${this.location.root}`);
    }
  }

  async disconnect(): Promise<void> {
    /* no-op */
  }

  async listDirectory(dir: string): Promise<DirectoryEntry[]> {
    const entries = await readdir(dir, { withFileTypes: true });
    const rows: DirectoryEntry[] = [];
    for (const entry of entries) {
      const full = joinPreservingSep(dir, entry.name);
      if (entry.isDirectory()) {
        rows.push({ name: entry.name, path: full, kind: "directory" });
      } else if (entry.isFile()) {
        rows.push({ name: entry.name, path: full, kind: "file" });
      }
    }
    rows.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return rows;
  }

  async readTree(dir?: string, maxDepth = 2): Promise<FileNode[]> {
    const target = dir ? assertInsideRoot(this.location.root, dir) : this.location.root;
    return readTree(target, maxDepth);
  }

  async readText(absPath: string): Promise<string> {
    return readTextFile(assertInsideRoot(this.location.root, absPath));
  }

  async writeText(absPath: string, content: string): Promise<void> {
    return writeTextFile(assertInsideRoot(this.location.root, absPath), content);
  }

  async resolveInsideRoot(path: string): Promise<string> {
    return assertInsideRoot(this.location.root, path);
  }
}
