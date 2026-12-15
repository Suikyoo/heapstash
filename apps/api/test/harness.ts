import { inject } from "vitest";
import { Client as PgClient, Pool } from "pg";
import { Client as SshClient, type SFTPWrapper } from "ssh2";
import { randomBytes } from "node:crypto";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildApp } from "../src/app.js";
import { loadConfig, type AppConfig } from "../src/config.js";
import { ensureFirstAdmin } from "../src/auth.js";
import { migrate } from "../src/db/migrate.js";

export const BOOTSTRAP_PASSWORD = "bootstrap-password-1";
export const ADMIN_PASSWORD = "admin-password-12345";

export type Harness = Awaited<ReturnType<typeof startHarness>>;

export async function startHarness(overrides: Partial<AppConfig> = {}, options: { skipSeed?: boolean } = {}) {
  const adminUrl = inject("pgUrl");
  const dbName = `t_${randomBytes(6).toString("hex")}`;
  const admin = new PgClient({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();
  const pool = new Pool({ connectionString: adminUrl.replace(/\/postgres$/, `/${dbName}`) });
  const masterKey = randomBytes(32);
  const config: AppConfig = { ...loadConfig({}), adminUsername: "admin", adminBootstrapPassword: BOOTSTRAP_PASSWORD, ...overrides };
  await migrate(pool);
  if (!options.skipSeed) await ensureFirstAdmin(pool, config);
  const app = await buildApp({ pool, masterKey, config, logger: false });
  await app.ready();
  const remote = await openRemote();
  let adminReady = false;
  const folder = `/upload/${randomBytes(4).toString("hex")}`;
  await remote.mkdir(folder);

  const harness = {
    app, pool, config, masterKey, remote, folder,
    sftpPort: inject("sftpPort"),
    client: (credentials?: { username: string; password: string }) => new ApiClient(app, credentials),
    /** Signs in as the seeded Admin and completes the forced password change. */
    async admin(): Promise<ApiClient> {
      if (!adminReady) {
        const c = new ApiClient(app);
        await c.login("admin", BOOTSTRAP_PASSWORD);
        await c.post("/api/auth/password", { currentPassword: BOOTSTRAP_PASSWORD, newPassword: ADMIN_PASSWORD });
        adminReady = true;
      }
      const fresh = new ApiClient(app);
      const response = await fresh.login("admin", ADMIN_PASSWORD);
      if (response.statusCode !== 200) throw new Error(`admin login failed: ${response.body}`);
      return fresh;
    },
    /** Creates a User with a usable password and returns a signed-in client. */
    async user(admin: ApiClient, username: string, password = "user-password-12345"): Promise<ApiClient & { id: string }> {
      const created = await admin.post("/api/admin/users", { username, password: "temporary-password-1" });
      const c = new ApiClient(app);
      await c.login(username, "temporary-password-1");
      await c.post("/api/auth/password", { currentPassword: "temporary-password-1", newPassword: password });
      const again = new ApiClient(app) as ApiClient & { id: string };
      await again.login(username, password);
      again.id = created.json().id;
      return again;
    },
    /** Creates a Connection to the test SFTP server, pins its host key and grants `grants`. */
    async connection(admin: ApiClient, opts: { name?: string; rootPath?: string; grants?: Array<[ApiClient & { id: string }, "none" | "read-only" | "read-write"]>; credential?: unknown; pin?: boolean } = {}) {
      const created = await admin.post("/api/connections", {
        name: opts.name ?? `conn-${randomBytes(3).toString("hex")}`, host: "127.0.0.1", port: inject("sftpPort"), username: "user",
        rootPath: opts.rootPath ?? folder, credential: opts.credential ?? { type: "password", value: "pass" },
      });
      if (created.statusCode !== 201) throw new Error(`create connection failed: ${created.body}`);
      const id = created.json().id as string;
      if (opts.pin !== false) {
        const probe = (await admin.post(`/api/connections/${id}/test`)).json();
        if (!probe.fingerprint) throw new Error(`no fingerprint: ${JSON.stringify(probe)}`);
        const confirm = await admin.post(`/api/connections/${id}/confirm-host-key`, { fingerprint: probe.fingerprint });
        if (confirm.statusCode !== 200) throw new Error(`confirm failed: ${confirm.body}`);
      }
      for (const [user, level] of opts.grants ?? []) await admin.put(`/api/connections/${id}/grants/${user.id}`, { level });
      return id;
    },
    async close() { await app.close(); await pool.end(); remote.close(); },
  };
  return harness;
}

type RequestOptions = { headers?: Record<string, string>; query?: Record<string, string>; payload?: any };

export class ApiClient {
  cookie = "";
  csrf = "";
  constructor(private app: FastifyInstance, private credentials?: { username: string; password: string }) {}

  async login(username: string, password: string): Promise<LightMyRequestResponse> {
    const response = await this.app.inject({ method: "POST", url: "/api/auth/login", payload: { username, password } });
    const set = response.cookies.find(c => c.name === "session");
    if (set) { this.cookie = `session=${set.value}`; this.csrf = response.json().csrfToken; }
    return response;
  }

  request(method: string, url: string, body?: unknown, opts: RequestOptions & { csrf?: string | null } = {}): Promise<LightMyRequestResponse> {
    const headers: Record<string, string> = { ...opts.headers };
    if (this.cookie) headers.cookie = this.cookie;
    const csrf = opts.csrf === undefined ? this.csrf : opts.csrf;
    if (csrf && method !== "GET") headers["x-csrf-token"] = csrf;
    return this.app.inject({ method: method as any, url, headers, payload: body as any, query: opts.query });
  }
  get = (url: string, opts?: RequestOptions) => this.request("GET", url, undefined, opts);
  post = (url: string, body?: unknown, opts?: RequestOptions & { csrf?: string | null }) => this.request("POST", url, body, opts);
  put = (url: string, body?: unknown) => this.request("PUT", url, body);
  patch = (url: string, body?: unknown) => this.request("PATCH", url, body);
  delete = (url: string) => this.request("DELETE", url);
}

/** Direct SFTP access to the test server, used to arrange and inspect remote state. */
export async function openRemote() {
  const client = new SshClient();
  await new Promise<void>((resolve, reject) => {
    client.once("ready", resolve).once("error", reject)
      .connect({ host: "127.0.0.1", port: inject("sftpPort"), username: "user", password: "pass" });
  });
  client.on("error", () => undefined); // the server restarts in some tests
  const sftp = await new Promise<SFTPWrapper>((resolve, reject) => client.sftp((e, s) => (e ? reject(e) : resolve(s))));
  const p = <T>(fn: (cb: (e: any, v?: T) => void) => void) => new Promise<T>((resolve, reject) => fn((e, v) => (e ? reject(e) : resolve(v as T))));
  return {
    sftp, close: () => client.end(),
    mkdir: (path: string) => p<void>(cb => sftp.mkdir(path, cb)),
    write: (path: string, data: string | Buffer) => p<void>(cb => sftp.writeFile(path, data, cb)),
    read: (path: string) => p<Buffer>(cb => sftp.readFile(path, cb)),
    list: async (path: string) => (await p<any[]>(cb => sftp.readdir(path, cb))).map(e => e.filename as string).sort(),
    exists: (path: string) => new Promise<boolean>(resolve => sftp.lstat(path, e => resolve(!e))),
    symlink: (target: string, path: string) => p<void>(cb => sftp.symlink(target, path, cb)),
  };
}
