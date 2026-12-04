import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { Client, SFTPWrapper } from "ssh2";
import { FileStorage, LocalHostBackend, SshHostsStore } from "@deyin/host-core";
import { execCommand } from "../src/main/automations/ssh-client.js";
import { SshConnectionPool } from "../src/main/remote/connection-pool.js";
import { WorkspaceService } from "../src/main/remote/workspace-service.js";
import { normalizeTrustRoot, WorkspaceTrustStore } from "../src/main/workspace-trust.js";

class FakeSshClient extends EventEmitter {
  ended = false;
  sftpCalls = 0;
  sftpFail = false;

  sftp(cb: (err: Error | null, sftp?: SFTPWrapper) => void): void {
    this.sftpCalls += 1;
    if (this.sftpFail) {
      queueMicrotask(() => cb(new Error("SFTP subsystem rejected")));
      return;
    }
    const fakeSftp = {
      readdir: (_dir: string, done: (err: Error | null, list?: unknown[]) => void) => done(null, []),
    } as unknown as SFTPWrapper;
    queueMicrotask(() => cb(null, fakeSftp));
  }

  end(): void {
    this.ended = true;
    this.emit("close");
  }
}

test("WorkspaceTrustStore treats equivalent Windows and WSL path variants as the same root", () => {
  let saved: string[] = [];
  const store = new WorkspaceTrustStore(
    () => ["C:\\Users\\Dev\\Proj\\"],
    (roots) => {
      saved = roots;
    },
  );
  assert.equal(store.isTrusted("c:/Users/Dev/Proj"), true);
  assert.equal(store.isTrusted("C:\\Users\\Dev\\Proj"), true);
  assert.equal(store.isTrusted("C:/Users/Dev/Proj/"), true);

  store.trust("\\\\wsl.localhost\\Ubuntu-22.04\\home\\me\\app\\");
  assert.equal(store.isTrusted("//wsl.localhost/Ubuntu-22.04/home/me/app"), true);
  assert.equal(store.isTrusted("\\\\wsl.localhost\\Ubuntu-22.04\\home\\me\\app"), true);
  assert.ok(saved.includes("//wsl.localhost/Ubuntu-22.04/home/me/app"));
  assert.equal(normalizeTrustRoot("/home/me/app/"), "/home/me/app");
});

test("LocalHostBackend validates folder existence and surfaces listDirectory errors", async () => {
  const dir = mkdtempSync(join(tmpdir(), "deyin-local-backend-"));
  const file = join(dir, "plain.txt");
  const sub = join(dir, "sub");
  writeFileSync(file, "hello");
  mkdirSync(sub);

  try {
    const ok = new LocalHostBackend(dir);
    await ok.connect();
    const entries = await ok.listDirectory(dir);
    assert.ok(entries.some((e) => e.name === "sub" && e.kind === "directory"));
    assert.ok(entries.some((e) => e.name === "plain.txt" && e.kind === "file"));

    const missing = new LocalHostBackend(join(dir, "does-not-exist"));
    await assert.rejects(() => missing.connect(), /Folder not found/);
    await assert.rejects(() => missing.listDirectory(join(dir, "does-not-exist")));

    const notDir = new LocalHostBackend(file);
    await assert.rejects(() => notDir.connect(), /not a folder/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("SshConnectionPool ref-counts concurrent acquires, cleans up SFTP errors, recovers from failed connects, and evicts dropped sockets", async () => {
  const clients: FakeSshClient[] = [];
  let failNextConnect = false;
  let failNextSftp = false;

  const pool = new SshConnectionPool(async () => {
    if (failNextConnect) {
      failNextConnect = false;
      throw new Error("ECONNREFUSED");
    }
    await new Promise((r) => setTimeout(r, 15));
    const c = new FakeSshClient();
    c.sftpFail = failNextSftp;
    failNextSftp = false;
    clients.push(c);
    return { client: c as unknown as Client, fingerprint: "SHA256:test" };
  });

  const dummyHosts = {} as SshHostsStore;

  // 1. Concurrent acquires share a single SSH client and increment refs to 2.
  const [a, b] = await Promise.all([
    pool.acquire({ hostId: "h1", hosts: dummyHosts }),
    pool.acquire({ hostId: "h1", hosts: dummyHosts }),
  ]);
  assert.equal(clients.length, 1);
  assert.equal(a.client, b.client);

  // Releasing one must NOT close the shared client.
  a.release();
  assert.equal(clients[0]!.ended, false, "first release must leave shared client open for second consumer");
  // Releasing the second drops refs to 0 and closes it.
  b.release();
  assert.equal(clients[0]!.ended, true, "last release must close client");

  // 2. Failed connect must not poison pending map — retry succeeds cleanly.
  failNextConnect = true;
  await assert.rejects(() => pool.acquire({ hostId: "h2", hosts: dummyHosts }), /ECONNREFUSED/);
  const recovered = await pool.acquire({ hostId: "h2", hosts: dummyHosts });
  assert.equal(clients.length, 2);
  recovered.release();
  assert.equal(clients[1]!.ended, true);

  // 3. Failed openSftp must decrement ref and close client (no leak).
  failNextSftp = true;
  await assert.rejects(() => pool.acquire({ hostId: "h3", hosts: dummyHosts }), /SFTP subsystem rejected/);
  assert.equal(clients[2]!.ended, true, "client must be closed when openSftp fails");

  // 4. Dropped socket evicts pooled entry so next acquire opens a fresh connection.
  const firstLive = await pool.acquire({ hostId: "h4", hosts: dummyHosts });
  const c4 = clients[3]!;
  c4.emit("close"); // simulate network drop
  const secondLive = await pool.acquire({ hostId: "h4", hosts: dummyHosts });
  assert.notEqual(secondLive.client, firstLive.client, "dead socket must be evicted and replaced");
  firstLive.release();
  assert.equal(clients[4]!.ended, false, "releasing evicted lease must not close replacement client");
  secondLive.release();
  assert.equal(clients[4]!.ended, true);
});

test("execCommand resolves stdout/stderr/exitCode and rejects on timeout", async () => {
  const okClient = {
    exec(_cmd: string, cb: (err: Error | null, stream: EventEmitter & { stderr: EventEmitter; close: () => void }) => void) {
      const stream = Object.assign(new EventEmitter(), {
        stderr: new EventEmitter(),
        close: () => undefined,
      });
      cb(null, stream);
      queueMicrotask(() => {
        stream.emit("data", Buffer.from("hello\n"));
        stream.stderr.emit("data", Buffer.from("warn\n"));
        stream.emit("close", 0);
      });
    },
  } as unknown as Client;

  const res = await execCommand(okClient, "echo hello", 5_000);
  assert.deepEqual(res, { stdout: "hello\n", stderr: "warn\n", code: 0 });

  const stalledClient = {
    exec(_cmd: string, cb: (err: Error | null, stream: EventEmitter & { stderr: EventEmitter; close: () => void }) => void) {
      const stream = Object.assign(new EventEmitter(), {
        stderr: new EventEmitter(),
        close: () => undefined,
      });
      cb(null, stream);
      // never closes
    },
  } as unknown as Client;

  await assert.rejects(() => execCommand(stalledClient, "sleep 999", 50), /timed out/i);
});

test("WorkspaceService keeps same-host SSH client alive across folder switches, closes old host on host switch, resolves labels & ~, and preserves workspace on failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "deyin-ws-service-"));
  try {
    const storage = new FileStorage(dir);
    const sshHosts = new SshHostsStore(storage);
    const hostA = sshHosts.add({
      label: "ProdBox",
      host: "10.0.0.1",
      port: 22,
      username: "deploy",
      authMethod: "password",
      password: "secret",
    });
    const hostB = sshHosts.add({
      label: "StagingBox",
      host: "10.0.0.2",
      port: 22,
      username: "deploy",
      authMethod: "password",
      password: "secret",
    });

    const clientsByHost = new Map<string, FakeSshClient[]>();
    const pool = new SshConnectionPool(async (opts) => {
      const c = new FakeSshClient();
      const arr = clientsByHost.get(opts.hostId) ?? [];
      arr.push(c);
      clientsByHost.set(opts.hostId, arr);
      return { client: c as unknown as Client, fingerprint: "SHA256:fp" };
    });

    const validDirs = new Set(["/srv/app1", "/srv/app2", "/home/deploy/repo", "/opt/staging"]);
    const execFn = async (_client: Client, cmd: string) => {
      if (cmd.includes("$HOME")) return { stdout: "/home/deploy", stderr: "", code: 0 };
      const match = /test -d '([^']+)'/.exec(cmd);
      const path = match?.[1] ?? "";
      return { stdout: "", stderr: "", code: validDirs.has(path) ? 0 : 1 };
    };

    const ws = new WorkspaceService(sshHosts, { pool, execFn });

    // 1. Connect to hostA:/srv/app1 without explicit hostLabel -> auto-resolves "ProdBox".
    const s1 = await ws.connectRemote(hostA.id, "/srv/app1");
    assert.equal(s1.connected, true);
    assert.equal(s1.label, "ProdBox:/srv/app1");
    const clientA = clientsByHost.get(hostA.id)?.[0];
    assert.ok(clientA);
    assert.equal(clientA.ended, false);

    // 2. Switch to another folder on the SAME host (hostA:/srv/app2) -> clientA MUST stay alive!
    const s2 = await ws.connectRemote(hostA.id, "/srv/app2");
    assert.equal(s2.connected, true);
    assert.equal(s2.label, "ProdBox:/srv/app2");
    assert.equal(clientsByHost.get(hostA.id)?.length, 1, "same-host switch should reuse pooled client");
    assert.equal(clientA.ended, false, "same-host switch must NOT close the shared SSH client");

    // 3. Tilde expansion resolves against $HOME.
    const s3 = await ws.connectRemote(hostA.id, "~/repo");
    assert.equal(s3.connected, true);
    assert.equal(s3.label, "ProdBox:/home/deploy/repo");
    assert.equal(clientA.ended, false);

    // 4. Failed connectRemote to nonexistent path preserves previous live workspace!
    const failed = await ws.connectRemote(hostA.id, "/does/not/exist");
    assert.equal(failed.connected, false);
    assert.match(failed.error ?? "", /Remote path not found/);
    assert.equal(ws.getState().connected, true, "previous workspace must stay connected after failed switch");
    assert.equal(ws.getState().label, "ProdBox:/home/deploy/repo");
    assert.equal(clientA.ended, false);

    // 5. Switch to a DIFFERENT host (hostB) -> closes clientA and keeps clientB alive.
    const s4 = await ws.connectRemote(hostB.id, "/opt/staging");
    assert.equal(s4.connected, true);
    assert.equal(s4.label, "StagingBox:/opt/staging");
    assert.equal(clientA.ended, true, "old host client must close after switching to another host");
    const clientB = clientsByHost.get(hostB.id)?.[0];
    assert.ok(clientB);
    assert.equal(clientB.ended, false);

    await ws.disconnect();
    assert.equal(clientB.ended, true);
    await storage.flush();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
