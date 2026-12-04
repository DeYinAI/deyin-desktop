import type { Client, SFTPWrapper } from "ssh2";
import { connectSsh, type SshConnectOptions, type SshSession } from "../automations/ssh-client.js";

export type SshConnector = (opts: SshConnectOptions) => Promise<SshSession>;

interface PooledConnection {
  client: Client;
  sftp: SFTPWrapper | null;
  refs: number;
  hostId: string;
  dead: boolean;
}

/** One persistent ssh2 client per hostId, ref-counted by workspace consumers. */
export class SshConnectionPool {
  private readonly pool = new Map<string, PooledConnection>();
  private readonly pending = new Map<string, Promise<PooledConnection>>();

  constructor(private readonly connector: SshConnector = connectSsh) {}

  async acquire(opts: SshConnectOptions): Promise<{ client: Client; sftp: SFTPWrapper; release: () => void }> {
    const existing = this.pool.get(opts.hostId);
    if (existing && !existing.dead) {
      existing.refs += 1;
      try {
        const sftp = existing.sftp ?? (await this.openSftp(existing.client));
        existing.sftp = sftp;
        return { client: existing.client, sftp, release: () => this.release(opts.hostId, existing) };
      } catch (err) {
        this.release(opts.hostId, existing);
        throw err;
      }
    }

    let pending = this.pending.get(opts.hostId);
    if (!pending) {
      pending = this.connectNew(opts).finally(() => {
        if (this.pending.get(opts.hostId) === pending) {
          this.pending.delete(opts.hostId);
        }
      });
      this.pending.set(opts.hostId, pending);
    }

    const conn = await pending;
    if (conn.dead) {
      throw new Error("SSH connection closed before becoming ready.");
    }
    conn.refs += 1;
    this.pool.set(opts.hostId, conn);

    try {
      const sftp = conn.sftp ?? (await this.openSftp(conn.client));
      conn.sftp = sftp;
      return { client: conn.client, sftp, release: () => this.release(opts.hostId, conn) };
    } catch (err) {
      this.release(opts.hostId, conn);
      throw err;
    }
  }

  private async connectNew(opts: SshConnectOptions): Promise<PooledConnection> {
    const session = await this.connector(opts);
    const conn: PooledConnection = {
      client: session.client,
      sftp: null,
      refs: 0,
      hostId: opts.hostId,
      dead: false,
    };
    const evict = () => {
      conn.dead = true;
      conn.sftp = null;
      if (this.pool.get(conn.hostId) === conn) {
        this.pool.delete(conn.hostId);
      }
    };
    session.client.on("close", evict);
    session.client.on("end", evict);
    session.client.on("error", evict);
    return conn;
  }

  private openSftp(client: Client): Promise<SFTPWrapper> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out opening SFTP subsystem.")), 15_000);
      client.sftp((err, sftp) => {
        clearTimeout(timer);
        if (err) reject(err);
        else resolve(sftp);
      });
    });
  }

  private release(hostId: string, target?: PooledConnection): void {
    const conn = target ?? this.pool.get(hostId);
    if (!conn) return;
    conn.refs = Math.max(0, conn.refs - 1);
    if (conn.refs === 0) {
      conn.dead = true;
      if (this.pool.get(hostId) === conn) {
        this.pool.delete(hostId);
      }
      try {
        conn.client.end();
      } catch {
        // already closed
      }
    }
  }

  disconnect(hostId: string): void {
    const conn = this.pool.get(hostId);
    if (conn) {
      conn.dead = true;
      this.pool.delete(hostId);
      try {
        conn.client.end();
      } catch {
        // already closed
      }
    }
  }

  disconnectAll(): void {
    for (const conn of this.pool.values()) {
      conn.dead = true;
      try {
        conn.client.end();
      } catch {
        // already closed
      }
    }
    this.pool.clear();
    this.pending.clear();
  }
}
