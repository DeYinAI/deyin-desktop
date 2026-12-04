import { homedir as nodeHomedir } from "node:os";
import { join } from "node:path";
import type { SshHostsStore } from "@deyin/host-core";
import {
  LocalHostBackend,
  RemoteHostBackend,
  RemoteGitService,
  listRemoteDirectory,
  type HostBackend,
  type WorkspaceLocation,
  type WorkspaceState,
} from "@deyin/host-core";
import { execCommand } from "../automations/ssh-client.js";
import { SshConnectionPool } from "./connection-pool.js";

function emptyState(): WorkspaceState {
  return {
    location: null,
    connected: false,
    connectionState: "disconnected",
    label: "",
  };
}

function labelFor(loc: WorkspaceLocation, hostLabel?: string): string {
  if (loc.kind === "remote") {
    const host = hostLabel ?? loc.hostId;
    return `${host}:${loc.root}`;
  }
  const home = nodeHomedir().replace(/\\/g, "/");
  const root = loc.root.replace(/\\/g, "/");
  if (root === home || root.startsWith(`${home}/`)) return `~${root.slice(home.length)}`;
  return root;
}

/** Manages the active HostBackend (local or remote SSH). */
export class WorkspaceService {
  private backend: HostBackend | null = null;
  private remoteGit: RemoteGitService | null = null;
  private state: WorkspaceState = emptyState();
  private poolRelease: (() => void) | null = null;
  private readonly pool: SshConnectionPool;
  private readonly execFn: (client: import("ssh2").Client, command: string, timeoutMs?: number) => Promise<{ stdout: string; stderr: string; code: number }>;

  constructor(
    private readonly sshHosts: SshHostsStore,
    opts?: {
      pool?: SshConnectionPool;
      execFn?: (client: import("ssh2").Client, command: string, timeoutMs?: number) => Promise<{ stdout: string; stderr: string; code: number }>;
    },
  ) {
    this.pool = opts?.pool ?? new SshConnectionPool();
    this.execFn = opts?.execFn ?? execCommand;
  }

  getRemoteGit(): RemoteGitService | null {
    return this.remoteGit;
  }

  isRemote(): boolean {
    return this.backend?.isRemote ?? false;
  }

  getBackend(): HostBackend | null {
    return this.backend;
  }

  getState(): WorkspaceState {
    return this.state;
  }

  displayRoot(): string | null {
    if (!this.state.location) return null;
    if (this.state.location.kind === "local") return this.state.location.root;
    return this.state.label;
  }

  execRoot(): string | null {
    return this.backend?.execRoot() ?? null;
  }

  private setState(patch: Partial<WorkspaceState>): WorkspaceState {
    this.state = { ...this.state, ...patch };
    return this.state;
  }

  async setLocal(root: string): Promise<WorkspaceState> {
    const loc: WorkspaceLocation = { kind: "local", root };
    const nextBackend = new LocalHostBackend(root);
    await nextBackend.connect();
    await this.teardownRemote();
    this.remoteGit = null;
    this.backend = nextBackend;
    return this.setState({
      location: loc,
      connected: true,
      connectionState: "connected",
      label: labelFor(loc),
      error: undefined,
    });
  }

  async connectRemote(hostId: string, remotePath: string, hostLabel?: string): Promise<WorkspaceState> {
    const resolvedLabel = hostLabel ?? this.sshHosts.get(hostId)?.label ?? this.sshHosts.get(hostId)?.host;
    let acquired: { client: import("ssh2").Client; sftp: import("ssh2").SFTPWrapper; release: () => void } | null = null;
    try {
      acquired = await this.pool.acquire({ hostId, hosts: this.sshHosts });
      const { client, sftp, release } = acquired;
      const exec = (command: string) => this.execFn(client, command);
      let targetPath = remotePath;
      if (targetPath === "~" || targetPath.startsWith("~/")) {
        const homeRes = await exec('printf "%s" "$HOME"');
        const remoteHome = homeRes.stdout.trim();
        if (remoteHome.startsWith("/")) {
          targetPath = targetPath === "~" ? remoteHome : `${remoteHome}${targetPath.slice(1)}`;
        }
      }
      const backend = new RemoteHostBackend(
        hostId,
        targetPath,
        sftp,
        exec,
        false,
        resolvedLabel ? `${resolvedLabel}:${targetPath}` : undefined,
      );
      await backend.connect();

      // Swap cleanly only after the new remote workspace is verified reachable.
      // Release ONLY the old lease (never force-disconnect the hostId), so switching
      // to another folder on the same SSH host decrements refs 2->1 and keeps the
      // shared connection alive, while switching hosts drops the old host 1->0 and closes it.
      await this.teardownRemote();
      this.poolRelease = release;
      this.backend = backend;
      this.remoteGit = new RemoteGitService(exec, backend.location.root);
      const loc = backend.location;
      return this.setState({
        location: loc,
        connected: true,
        connectionState: "connected",
        label: labelFor(loc, resolvedLabel),
        error: undefined,
      });
    } catch (err) {
      if (acquired) {
        acquired.release();
      }
      return {
        ...this.state,
        connected: false,
        connectionState: "error",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async disconnect(): Promise<WorkspaceState> {
    await this.teardownRemote();
    this.backend = null;
    this.remoteGit = null;
    return this.setState(emptyState());
  }

  private async teardownRemote(): Promise<void> {
    if (this.poolRelease) {
      this.poolRelease();
      this.poolRelease = null;
    }
    await this.backend?.disconnect();
  }

  async listLocalDirectory(dir: string) {
    const backend = new LocalHostBackend(dir);
    return backend.listDirectory(dir);
  }

  async listRemoteDirectory(hostId: string, dir: string) {
    const { client, sftp, release } = await this.pool.acquire({ hostId, hosts: this.sshHosts });
    try {
      let target = dir;
      if (!target || target === "~" || target.startsWith("~/")) {
        const res = await this.execFn(client, 'printf "%s" "$HOME"', 10_000).catch(() => null);
        const home = res?.stdout.trim();
        if (home && home.startsWith("/")) {
          target = !target || target === "~" ? home : `${home}${target.slice(1)}`;
        } else {
          target = "/home";
        }
      }
      return await listRemoteDirectory(sftp, target);
    } finally {
      release();
    }
  }

  dispose(): void {
    void this.teardownRemote();
    this.pool.disconnectAll();
  }
}

export function defaultCloneRoot(): string {
  return join(nodeHomedir(), ".deyin", "clones");
}
