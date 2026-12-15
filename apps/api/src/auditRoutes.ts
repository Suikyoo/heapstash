import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { requireAdmin } from "./auth.js";
import { badRequest } from "./errors.js";

export function registerAuditRoutes(app: FastifyInstance, pool: Pool): void {
  app.get("/api/admin/audit", async (request) => {
    requireAdmin(request);
    const parsed = z.object({
      userId: z.string().uuid().optional(), username: z.string().optional(), connectionId: z.string().uuid().optional(),
      action: z.string().optional(), result: z.enum(["success", "failed", "denied"]).optional(),
      from: z.coerce.date().optional(), to: z.coerce.date().optional(),
      limit: z.coerce.number().int().min(1).max(500).default(100), offset: z.coerce.number().int().min(0).default(0),
    }).safeParse(request.query);
    if (!parsed.success) throw badRequest(parsed.error.issues.map(i => `${i.path.join(".")}: ${i.message}`).join("; "), "INVALID_QUERY");
    const q = parsed.data;
    const where: string[] = [];
    const values: unknown[] = [];
    const add = (sql: string, value: unknown) => where.push(sql.replaceAll("?", `$${values.push(value)}`));
    if (q.userId) add("user_id = ?", q.userId);
    if (q.username) add("username = ?", q.username);
    if (q.connectionId) add("connection_id = ?", q.connectionId);
    if (q.action) add("(action = ? OR starts_with(action, ? || '.'))", q.action);
    if (q.result) add("result = ?", q.result);
    if (q.from) add("created_at >= ?", q.from);
    if (q.to) add("created_at <= ?", q.to);
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const [rows, total] = await Promise.all([
      pool.query(`SELECT id, created_at AS "createdAt", user_id AS "userId", username, connection_id AS "connectionId", connection_name AS "connectionName",
                         action, path, dest_path AS "destPath", result, detail, ip
                  FROM audit_log ${clause} ORDER BY created_at DESC, id DESC LIMIT ${q.limit} OFFSET ${q.offset}`, values),
      pool.query(`SELECT count(*)::int AS n FROM audit_log ${clause}`, values),
    ]);
    return { total: total.rows[0].n, offset: q.offset, limit: q.limit, entries: rows.rows };
  });
}
