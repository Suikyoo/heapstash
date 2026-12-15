import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { requireAdmin, requireUser } from "../auth.js";
import { audit, actor } from "../audit.js";
import { loadConnection, requireGrant } from "../access.js";
import { AppError, badRequest, conflict, notFound } from "../errors.js";
import { encryptCredential } from "./vault.js";
import { openSession, SessionPool, type StoredConnection } from "./remote.js";

const PUBLIC = `c.id, c.name, c.host, c.port, c.username, c.root_path AS "rootPath", c.host_key_fingerprint AS "hostKeyFingerprint"`;

const rootPath = z.string().min(1).max(1024).refine(value => value.startsWith("/") && !value.split("/").includes(".."), "Root path must be absolute and cannot contain ..")
  .transform(value => value.replace(/\/+$/, "") || "/");
const credential = z.object({ type: z.enum(["password", "privateKey"]), value: z.string().min(1), passphrase: z.string().min(1).optional() });
const createInput = z.object({
  name: z.string().trim().min(1).max(120), host: z.string().trim().min(1).max(255),
  port: z.number().int().min(1).max(65535).default(22), username: z.string().trim().min(1).max(255),
  rootPath: rootPath.default("/"), credential,
});
const updateInput = createInput.partial().omit({ credential: true }).extend({ credential: credential.optional() });
const fingerprintInput = z.object({ fingerprint: z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/, "A valid SHA256 fingerprint is required") });

type Deps = { pool: Pool; masterKey: Buffer; sessions: SessionPool };

export function registerConnectionRoutes(app: FastifyInstance, { pool, masterKey, sessions }: Deps): void {
  const nameTaken = (error: unknown) => {
    if ((error as { code?: string }).code === "23505") throw conflict("A Connection with that name already exists", "CONNECTION_NAME_EXISTS");
    throw error;
  };

  app.get("/api/connections", async (request) => {
    const user = requireUser(request);
    return (await pool.query(
      `SELECT ${PUBLIC}, g.level FROM connections c JOIN grants g ON g.connection_id = c.id
       WHERE g.user_id = $1 AND g.level <> 'none' ORDER BY c.name`, [user.id])).rows;
  });

  app.get<{ Params: { connectionId: string } }>("/api/connections/:connectionId", async (request) => {
    const { conn, level } = await requireGrant(pool, request, request.params.connectionId, "read");
    return { id: conn.id, name: conn.name, rootPath: conn.root_path, hostKeyFingerprint: conn.host_key_fingerprint, level };
  });

  app.get("/api/admin/connections", async (request) => {
    requireAdmin(request);
    return (await pool.query(`SELECT ${PUBLIC}, c.created_at AS "createdAt" FROM connections c ORDER BY c.name`)).rows;
  });

  app.post("/api/connections", async (request, reply) => {
    requireAdmin(request);
    const parsed = createInput.safeParse(request.body);
    if (!parsed.success) throw badRequest(parsed.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; "), "INVALID_CONNECTION");
    const input = parsed.data;
    const enc = encryptCredential(JSON.stringify(input.credential), masterKey);
    try {
      const result = await pool.query(
        `INSERT INTO connections(name,host,port,username,root_path,credential_ciphertext,credential_nonce,credential_tag)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, name, host, port, username, root_path AS "rootPath", host_key_fingerprint AS "hostKeyFingerprint"`,
        [input.name, input.host, input.port, input.username, input.rootPath, enc.ciphertext, enc.nonce, enc.tag]);
      await audit(pool, { ...actor(request), connectionId: result.rows[0].id, connectionName: input.name, action: "connection.create", result: "success" });
      return reply.code(201).send(result.rows[0]);
    } catch (error) { return nameTaken(error); }
  });

  app.patch<{ Params: { connectionId: string } }>("/api/connections/:connectionId", async (request) => {
    requireAdmin(request);
    const existing = await loadConnection(pool, request.params.connectionId);
    const parsed = updateInput.safeParse(request.body);
    if (!parsed.success) throw badRequest(parsed.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; "), "INVALID_CONNECTION");
    const { credential: newCredential, ...fields } = parsed.data;
    const columns: Record<string, string> = { name: "name", host: "host", port: "port", username: "username", rootPath: "root_path" };
    const values: unknown[] = [existing.id];
    const sets: string[] = [];
    for (const [key, value] of Object.entries(fields)) if (value !== undefined) sets.push(`${columns[key]}=$${values.push(value)}`);
    if (newCredential) {
      const enc = encryptCredential(JSON.stringify(newCredential), masterKey);
      sets.push(`credential_ciphertext=$${values.push(enc.ciphertext)}`, `credential_nonce=$${values.push(enc.nonce)}`, `credential_tag=$${values.push(enc.tag)}`);
    }
    if (!sets.length) throw badRequest("No changes supplied", "EMPTY_UPDATE");
    // A different server needs its own host key confirmation.
    if ((fields.host !== undefined && fields.host !== existing.host) || (fields.port !== undefined && fields.port !== existing.port)) sets.push("host_key_fingerprint=NULL");
    try {
      const result = await pool.query(`UPDATE connections SET ${sets.join(", ")} WHERE id=$1 RETURNING id, name, host, port, username, root_path AS "rootPath", host_key_fingerprint AS "hostKeyFingerprint"`, values);
      sessions.evict(existing.id);
      await audit(pool, { ...actor(request), connectionId: existing.id, connectionName: result.rows[0].name, action: "connection.update", detail: [...Object.keys(fields), ...(newCredential ? ["credential"] : [])].join(","), result: "success" });
      return result.rows[0];
    } catch (error) { return nameTaken(error); }
  });

  app.delete<{ Params: { connectionId: string } }>("/api/connections/:connectionId", async (request, reply) => {
    requireAdmin(request);
    const existing = await loadConnection(pool, request.params.connectionId);
    await pool.query("DELETE FROM connections WHERE id=$1", [existing.id]);
    sessions.evict(existing.id);
    await audit(pool, { ...actor(request), connectionId: existing.id, connectionName: existing.name, action: "connection.delete", result: "success" });
    return reply.code(204).send();
  });

  /** Reads the server's host key without authenticating unless it already matches the pin. */
  async function probe(conn: StoredConnection) {
    try {
      const session = await openSession(conn, masterKey);
      session.client.end();
      return { connected: true as const, fingerprint: session.fingerprint! };
    } catch (error) {
      if (error instanceof AppError && (error.statusCode === 502 || error.code === "HOST_KEY_UNCONFIRMED" || error.code === "HOST_KEY_CHANGED")) {
        return { connected: false as const, code: error.code, message: error.message, fingerprint: error.extra.fingerprint as string | undefined };
      }
      throw error;
    }
  }
  const hostKeyStatus = (conn: StoredConnection, fingerprint?: string) =>
    !fingerprint ? "unknown" : !conn.host_key_fingerprint ? "unconfirmed" : conn.host_key_fingerprint === fingerprint ? "trusted" : "changed";

  app.post<{ Params: { connectionId: string } }>("/api/connections/:connectionId/test", async (request) => {
    requireAdmin(request);
    const conn = await loadConnection(pool, request.params.connectionId);
    const result = await probe(conn);
    await audit(pool, { ...actor(request), connectionId: conn.id, connectionName: conn.name, action: "connection.test", result: result.connected ? "success" : "failed", detail: result.connected ? undefined : result.message });
    return { ...result, hostKeyStatus: hostKeyStatus(conn, result.fingerprint), pinnedFingerprint: conn.host_key_fingerprint };
  });

  app.post<{ Params: { connectionId: string } }>("/api/connections/:connectionId/confirm-host-key", async (request) => {
    requireAdmin(request);
    const conn = await loadConnection(pool, request.params.connectionId);
    const body = fingerprintInput.safeParse(request.body);
    if (!body.success) throw badRequest(body.error.issues[0].message, "INVALID_FINGERPRINT");
    const result = await probe(conn);
    if (!result.fingerprint) throw new AppError(502, result.connected ? "REMOTE_ERROR" : result.code, result.connected ? "No host key observed" : result.message);
    if (result.fingerprint !== body.data.fingerprint) throw conflict("The server now presents a different host key than the one you confirmed. Test the Connection again.", "FINGERPRINT_MISMATCH", { fingerprint: result.fingerprint });
    await pool.query("UPDATE connections SET host_key_fingerprint=$2 WHERE id=$1", [conn.id, body.data.fingerprint]);
    sessions.evict(conn.id);
    await audit(pool, { ...actor(request), connectionId: conn.id, connectionName: conn.name, action: "connection.confirm_host_key", detail: body.data.fingerprint, result: "success" });
    return { id: conn.id, hostKeyFingerprint: body.data.fingerprint };
  });

  app.get("/api/admin/grants", async (request) => {
    requireAdmin(request);
    const [users, connections, grants] = await Promise.all([
      pool.query(`SELECT id, username, disabled_at AS "disabledAt" FROM users ORDER BY username`),
      pool.query(`SELECT id, name FROM connections ORDER BY name`),
      pool.query(`SELECT user_id AS "userId", connection_id AS "connectionId", level FROM grants`),
    ]);
    return { users: users.rows, connections: connections.rows, grants: grants.rows };
  });

  app.put<{ Params: { connectionId: string; userId: string } }>("/api/connections/:connectionId/grants/:userId", async (request) => {
    requireAdmin(request);
    const body = z.object({ level: z.enum(["none", "read-only", "read-write"]) }).safeParse(request.body);
    if (!body.success) throw badRequest("level must be none, read-only or read-write", "INVALID_GRANT");
    const conn = await loadConnection(pool, request.params.connectionId);
    const target = z.string().uuid().safeParse(request.params.userId).success
      ? (await pool.query("SELECT id, username FROM users WHERE id=$1", [request.params.userId])).rows[0] : undefined;
    if (!target) throw notFound("User not found", "USER_NOT_FOUND");
    const result = await pool.query(
      `INSERT INTO grants(user_id, connection_id, level) VALUES ($1,$2,$3)
       ON CONFLICT(user_id, connection_id) DO UPDATE SET level=EXCLUDED.level
       RETURNING user_id AS "userId", connection_id AS "connectionId", level`, [target.id, conn.id, body.data.level]);
    await audit(pool, { ...actor(request), connectionId: conn.id, connectionName: conn.name, action: "grant.set", detail: `${target.username}: ${body.data.level}`, result: "success" });
    return result.rows[0];
  });
}
