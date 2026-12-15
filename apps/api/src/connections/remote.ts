import { Client, type SFTPWrapper, type Stats, type FileEntryWithStats } from "ssh2";
import { createHash } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import { AppError, badRequest, conflict, forbidden, notFound } from "../errors.js";
import type { AppConfig } from "../config.js";
import { decryptCredential } from "./vault.js";

export type StoredConnection = {
  id: string; name: string; host: string; port: number; username: string; root_path: string;
  host_key_fingerprint: string | null;
  credential_ciphertext: string; credential_nonce: string; credential_tag: string;
};
export type Credential = { type: "password" | "privateKey"; value: string; passphrase?: string };
export type EntryKind = "file" | "folder" | "link";
export type EntryInfo = { name: string; kind: EntryKind; size: number; modifiedAt: string | null };

export const fingerprintOf = (key: Buffer | string) => `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;
export const TEMP_SUFFIX = /\.heapstash-[a-z0-9]+\.part$/;

export function readCredential(row: StoredConnection, masterKey: Buffer): Credential {
  return JSON.parse(decryptCredential({ version: 1, ciphertext: row.credential_ciphertext, nonce: row.credential_nonce, tag: row.credential_tag }, masterKey));
}

export type ConnectResult = { client: Client; sftp: SFTPWrapper; fingerprint?: string };

/** Opens one SSH+SFTP session. Only a server whose host key matches the pinned fingerprint is ever authenticated against. */
export async function openSession(conn: StoredConnection, masterKey: Buffer): Promise<ConnectResult> {
  const credential = readCredential(conn, masterKey);
  return new Promise((resolve, reject) => {
    const client = new Client();
    let observed: string | undefined;
    let settled = false;
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      client.end();
      if (error instanceof AppError) return reject(error);
      if (observed && observed !== conn.host_key_fingerprint) {
        return reject(conn.host_key_fingerprint
          ? conflict("The server's host key changed. An Admin must confirm the new fingerprint before this Connection can be used.", "HOST_KEY_CHANGED", { fingerprint: observed })
          : conflict("The server's host key has not been confirmed yet. An Admin must confirm its fingerprint.", "HOST_KEY_UNCONFIRMED", { fingerprint: observed }));
      }
      const message = error instanceof Error ? error.message : String(error);
      const authFailed = /authentication methods failed/i.test(message);
      reject(new AppError(502, authFailed ? "REMOTE_AUTH_FAILED" : "REMOTE_UNREACHABLE", authFailed ? "The server rejected the Connection's credential" : `Could not reach the server: ${message}`, observed ? { fingerprint: observed } : {}));
    };
    client.on("error", () => undefined); // errors after the first are expected noise (e.g. 'Connection lost before handshake')
    client.once("error", fail);
    client.once("ready", () => client.sftp((error, sftp) => {
      if (error) return fail(error);
      if (settled) return;
      settled = true;
      client.removeListener("error", fail);
      resolve({ client, sftp, fingerprint: observed });
    }));
    try {
      client.connect({
        host: conn.host, port: conn.port, username: conn.username, readyTimeout: 10_000,
        password: credential.type === "password" ? credential.value : undefined,
        privateKey: credential.type === "privateKey" ? credential.value : undefined,
        passphrase: credential.passphrase,
        hostVerifier: (key: Buffer | string) => {
          observed = fingerprintOf(key);
          // Refuse before authenticating: the credential is never sent to an unconfirmed or changed host.
          return observed === conn.host_key_fingerprint;
        },
      });
    } catch (error) { fail(error); }
  });
}

type PooledSession = { client: Client; sftp: SFTPWrapper; timer?: NodeJS.Timeout; broken: boolean };
type Waiter = { resolve: (s: PooledSession) => void; reject: (e: unknown) => void };
type ConnectionPool = { total: number; idle: PooledSession[]; waiters: Waiter[]; evicted?: boolean };

export class SessionPool {
  private pools = new Map<string, ConnectionPool>();
  constructor(private config: Pick<AppConfig, "sftpSessionCap" | "sftpIdleMs">, private masterKey: Buffer) {}

  private poolFor(id: string): ConnectionPool {
    let pool = this.pools.get(id);
    if (!pool) { pool = { total: 0, idle: [], waiters: [] }; this.pools.set(id, pool); }
    return pool;
  }

  async acquire(conn: StoredConnection): Promise<RemoteSession> {
    const pool = this.poolFor(conn.id);
    const session = await this.take(conn, pool);
    return new RemoteSession(conn, session, (broken) => this.release(conn, pool, session, broken));
  }

  private async take(conn: StoredConnection, pool: ConnectionPool): Promise<PooledSession> {
    while (pool.idle.length) {
      const idle = pool.idle.pop()!;
      clearTimeout(idle.timer);
      if (!idle.broken) return idle;
    }
    if (pool.total < this.config.sftpSessionCap) return this.create(conn, pool);
    return new Promise((resolve, reject) => pool.waiters.push({ resolve, reject }));
  }

  private async create(conn: StoredConnection, pool: ConnectionPool): Promise<PooledSession> {
    pool.total++;
    try {
      const { client, sftp } = await openSession(conn, this.masterKey);
      const session: PooledSession = { client, sftp, broken: false };
      const markBroken = () => { session.broken = true; };
      client.on("error", markBroken);
      client.on("close", () => { markBroken(); const index = pool.idle.indexOf(session); if (index >= 0) { pool.idle.splice(index, 1); pool.total--; } });
      return session;
    } catch (error) {
      pool.total--;
      this.feedWaiters(conn, pool, error);
      throw error;
    }
  }

  private release(conn: StoredConnection, pool: ConnectionPool, session: PooledSession, broken: boolean): void {
    if (pool.evicted) { clearTimeout(session.timer); session.client.end(); return; }
    if (broken || session.broken) {
      if (!session.broken) { session.broken = true; }
      session.client.end();
      pool.total--;
      this.feedWaiters(conn, pool);
      return;
    }
    const waiter = pool.waiters.shift();
    if (waiter) { waiter.resolve(session); return; }
    session.timer = setTimeout(() => {
      const index = pool.idle.indexOf(session);
      if (index >= 0) pool.idle.splice(index, 1);
      pool.total--;
      session.client.end();
    }, this.config.sftpIdleMs);
    session.timer.unref();
    pool.idle.push(session);
  }

  /** A slot freed up (or a connect failed): let one queued request try to open a new session. */
  private feedWaiters(conn: StoredConnection, pool: ConnectionPool, failure?: unknown): void {
    const waiter = pool.waiters.shift();
    if (!waiter) return;
    if (failure) { waiter.reject(failure); return; }
    this.create(conn, pool).then(waiter.resolve, waiter.reject);
  }

  /** Drop all sessions for a Connection (after edit, host-key confirmation or delete). */
  evict(connectionId: string): void {
    const pool = this.pools.get(connectionId);
    if (!pool) return;
    for (const idle of pool.idle.splice(0)) { clearTimeout(idle.timer); idle.client.end(); pool.total--; }
    for (const waiter of pool.waiters.splice(0)) waiter.reject(new AppError(502, "REMOTE_UNREACHABLE", "The Connection was changed"));
    pool.evicted = true; // leased sessions are closed when released
    this.pools.delete(connectionId);
  }

  closeAll(): void { for (const id of [...this.pools.keys()]) this.evict(id); }

  stats(id: string) { const pool = this.pools.get(id); return pool ? { total: pool.total, idle: pool.idle.length, waiting: pool.waiters.length } : { total: 0, idle: 0, waiting: 0 }; }
}

const call = <T>(fn: (cb: (error: any, value?: T) => void) => void): Promise<T> =>
  new Promise((resolve, reject) => { try { fn((error, value) => (error ? reject(mapSftpError(error)) : resolve(value as T))); } catch (error) { reject(mapSftpError(error)); } });

export function mapSftpError(error: any): Error {
  if (error instanceof AppError) return error;
  if (error?.code === 2) return notFound("No such file or folder", "ENTRY_NOT_FOUND");
  if (error?.code === 3) return forbidden("The server denied access to that Entry", "REMOTE_PERMISSION_DENIED");
  return new AppError(502, "REMOTE_ERROR", `The server reported an error: ${error?.message ?? error}`);
}

const kindOf = (attrs: Stats | { isSymbolicLink(): boolean; isDirectory(): boolean }): EntryKind =>
  attrs.isSymbolicLink() ? "link" : attrs.isDirectory() ? "folder" : "file";

export function validateRelative(relative: string): string[] {
  if (typeof relative !== "string") throw badRequest("Invalid Entry path", "INVALID_PATH");
  if (relative.startsWith("/") || relative.includes("\0")) throw badRequest("Entry paths are relative to the Connection root", "INVALID_PATH");
  const parts = relative.split("/");
  if (parts.length === 1 && parts[0] === "") return [];
  if (parts.some(part => part === "" || part === "." || part === "..")) throw badRequest("Entry path contains an invalid segment", "INVALID_PATH");
  return parts;
}

export function validateName(name: unknown): string {
  if (typeof name !== "string" || !name.trim() || name === "." || name === ".." || name.includes("/") || name.includes("\0") || name.length > 255) {
    throw badRequest("Names cannot be empty, contain slashes or be . or ..", "INVALID_NAME");
  }
  if (TEMP_SUFFIX.test(name)) throw badRequest("That name is reserved", "INVALID_NAME");
  return name;
}

const posixDirname = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const within = (root: string, path: string) => root === "/" || path === root || path.startsWith(`${root}/`);

export type Resolved = { full: string; rel: string[]; attrs: Stats | null };

/** One leased SFTP session plus confined filesystem operations. */
export class RemoteSession {
  private realRoot?: string;
  constructor(public conn: StoredConnection, private session: PooledSession, private onRelease: (broken: boolean) => void) {}
  get sftp(): SFTPWrapper { return this.session.sftp; }
  private released = false;
  release(broken = false): void { if (this.released) return; this.released = true; this.onRelease(broken); }

  private async root(): Promise<string> {
    if (!this.realRoot) {
      try { this.realRoot = await call<string>(cb => this.sftp.realpath(this.conn.root_path, cb)); }
      catch { throw new AppError(502, "ROOT_UNAVAILABLE", "The Connection's root path is not available on the server"); }
    }
    return this.realRoot;
  }

  lstat(path: string): Promise<Stats | null> {
    return new Promise((resolve, reject) => this.sftp.lstat(path, (error, stats) => {
      if (!error) return resolve(stats);
      if ((error as any).code === 2) return resolve(null);
      reject(mapSftpError(error));
    }));
  }

  /** Resolve a root-relative Entry path. Parents must stay inside the root once links are resolved; the last segment is never followed. */
  async resolve(relative: string): Promise<Resolved> {
    const rel = validateRelative(relative);
    const root = await this.root();
    const full = rel.length ? `${root === "/" ? "" : root}/${rel.join("/")}` : root;
    if (rel.length) {
      let parentReal: string;
      try { parentReal = await call<string>(cb => this.sftp.realpath(posixDirname(full), cb)); }
      catch (error) { throw error instanceof AppError && error.code === "ENTRY_NOT_FOUND" ? notFound("Folder not found", "ENTRY_NOT_FOUND") : error; }
      if (!within(root, parentReal)) throw badRequest("Entry is outside the Connection root", "INVALID_PATH");
      if (parentReal !== posixDirname(full)) throw badRequest("Links are not followed", "LINK_NOT_FOLLOWED");
    }
    return { full, rel, attrs: await this.lstat(full) };
  }

  async resolveExisting(relative: string): Promise<Resolved & { attrs: Stats }> {
    const resolved = await this.resolve(relative);
    if (!resolved.attrs) throw notFound("No such file or folder", "ENTRY_NOT_FOUND");
    return resolved as Resolved & { attrs: Stats };
  }

  async resolveFolder(relative: string): Promise<Resolved> {
    const resolved = await this.resolveExisting(relative);
    if (resolved.attrs.isSymbolicLink()) throw badRequest("Links are not followed", "LINK_NOT_FOLLOWED");
    if (!resolved.attrs.isDirectory()) throw badRequest("That Entry is not a folder", "NOT_A_FOLDER");
    return resolved;
  }

  async resolveFile(relative: string): Promise<Resolved & { attrs: Stats }> {
    const resolved = await this.resolveExisting(relative);
    if (resolved.attrs.isSymbolicLink()) throw badRequest("Links are not followed", "LINK_NOT_FOLLOWED");
    if (!resolved.attrs.isFile()) throw badRequest("That Entry is not a file", "NOT_A_FILE");
    return resolved;
  }

  async list(full: string, includeTemp = false): Promise<EntryInfo[]> {
    const raw = await call<FileEntryWithStats[]>(cb => this.sftp.readdir(full, cb));
    return raw.filter(entry => entry.filename !== "." && entry.filename !== ".." && (includeTemp || !TEMP_SUFFIX.test(entry.filename))).map(entry => ({
      name: entry.filename, kind: kindOf(entry.attrs), size: entry.attrs.size,
      modifiedAt: entry.attrs.mtime ? new Date(entry.attrs.mtime * 1000).toISOString() : null,
    }));
  }

  readStream(full: string, range?: { start: number; end: number }): Readable { return this.sftp.createReadStream(full, range); }
  writeStream(full: string): Writable { return this.sftp.createWriteStream(full, { flags: "wx", mode: 0o644 }); }
  mkdir(full: string): Promise<void> { return call<void>(cb => this.sftp.mkdir(full, cb)); }
  unlink(full: string): Promise<void> { return call<void>(cb => this.sftp.unlink(full, cb)); }
  rmdir(full: string): Promise<void> { return call<void>(cb => this.sftp.rmdir(full, cb)); }
  rename(from: string, to: string): Promise<void> { return call<void>(cb => this.sftp.rename(from, to, cb)); }

  /** Depth-first walk that never follows links. Yields paths relative to `full`. */
  async *walk(full: string, prefix = ""): AsyncGenerator<{ path: string; full: string; kind: EntryKind; size: number; mtime: number }> {
    for (const entry of await this.list(full)) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      const child = `${full === "/" ? "" : full}/${entry.name}`;
      yield { path, full: child, kind: entry.kind, size: entry.size, mtime: entry.modifiedAt ? Date.parse(entry.modifiedAt) / 1000 : 0 };
      if (entry.kind === "folder") yield* this.walk(child, path);
    }
  }

  async countDescendants(full: string): Promise<number> {
    let count = 0;
    for await (const _ of this.walk(full)) count++;
    return count;
  }

  async removeTree(full: string): Promise<void> {
    const attrs = await this.lstat(full);
    if (!attrs) return;
    if (attrs.isDirectory() && !attrs.isSymbolicLink()) {
      for (const entry of await this.list(full, true)) await this.removeTree(`${full}/${entry.name}`);
      await this.rmdir(full);
    } else await this.unlink(full);
  }
}

/** Lease a session for one short operation. A remote/transport failure discards the session so later requests reconnect. */
export async function withRemote<T>(sessions: SessionPool, conn: StoredConnection, fn: (remote: RemoteSession) => Promise<T>): Promise<T> {
  const remote = await sessions.acquire(conn);
  let broken = false;
  try { return await fn(remote); }
  catch (error) { if (error instanceof AppError && error.statusCode === 502) broken = true; throw error; }
  finally { remote.release(broken); }
}
