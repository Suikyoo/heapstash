import type { FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { requireUser } from "./auth.js";
import { audit, actor } from "./audit.js";
import { forbidden, notFound } from "./errors.js";
import type { StoredConnection } from "./connections/remote.js";

export type Level = "none" | "read-only" | "read-write";
export type Need = "read" | "write";

const uuid = z.string().uuid();

export async function loadConnection(pool: Pool, id: string): Promise<StoredConnection> {
  if (!uuid.safeParse(id).success) throw notFound("Connection not found", "CONNECTION_NOT_FOUND");
  const result = await pool.query("SELECT * FROM connections WHERE id=$1", [id]);
  if (!result.rowCount) throw notFound("Connection not found", "CONNECTION_NOT_FOUND");
  return result.rows[0];
}

/** Checked on every request; nothing is cached. */
export async function requireGrant(pool: Pool, request: FastifyRequest, connectionId: string, need: Need, action?: string): Promise<{ conn: StoredConnection; level: Level }> {
  const user = requireUser(request);
  const conn = await loadConnection(pool, connectionId);
  const grant = await pool.query("SELECT level FROM grants WHERE user_id=$1 AND connection_id=$2", [user.id, conn.id]);
  const level: Level = grant.rows[0]?.level ?? "none";
  const allowed = need === "read" ? level !== "none" : level === "read-write";
  if (!allowed) {
    if (action) await audit(pool, { ...actor(request), connectionId: conn.id, connectionName: conn.name, action, result: "denied", detail: `needs ${need}, has ${level}` });
    throw forbidden(need === "write" && level === "read-only" ? "You have read-only access to this Connection" : "You do not have access to this Connection", "NO_GRANT");
  }
  return { conn, level };
}
