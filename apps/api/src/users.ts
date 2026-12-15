import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import type { AppConfig } from "./config.js";
import { hashPassword, requireAdmin } from "./auth.js";
import { audit, actor } from "./audit.js";
import { badRequest, conflict, notFound } from "./errors.js";

const USER_COLUMNS = `id, username, is_admin AS "isAdmin", disabled_at AS "disabledAt", must_change_password AS "mustChangePassword", created_at AS "createdAt"`;

export function registerUserRoutes(app: FastifyInstance, pool: Pool, config: AppConfig): void {
  const password = z.string().min(config.minPasswordLength, `Password must be at least ${config.minPasswordLength} characters`).max(256);
  const uuid = z.string().uuid();

  app.get("/api/admin/users", async (request) => {
    requireAdmin(request);
    return (await pool.query(`SELECT ${USER_COLUMNS} FROM users ORDER BY username`)).rows;
  });

  app.post("/api/admin/users", async (request, reply) => {
    requireAdmin(request);
    const parsed = z.object({ username: z.string().trim().min(1).max(120), password, isAdmin: z.boolean().default(false) }).safeParse(request.body);
    if (!parsed.success) throw badRequest(parsed.error.issues[0].message, "INVALID_USER");
    try {
      const inserted = await pool.query(`INSERT INTO users(username,password_hash,is_admin,must_change_password) VALUES($1,$2,$3,true) RETURNING ${USER_COLUMNS}`,
        [parsed.data.username, await hashPassword(parsed.data.password), parsed.data.isAdmin]);
      await audit(pool, { ...actor(request), action: "user.create", detail: parsed.data.username, result: "success" });
      return reply.code(201).send(inserted.rows[0]);
    } catch (error) {
      if ((error as { code?: string }).code === "23505") throw conflict("A User with that username already exists", "USERNAME_EXISTS");
      throw error;
    }
  });

  app.patch<{ Params: { userId: string } }>("/api/admin/users/:userId", async (request, reply) => {
    const admin = requireAdmin(request);
    const userId = uuid.safeParse(request.params.userId);
    const body = z.object({ disabled: z.boolean() }).safeParse(request.body);
    if (!userId.success) throw notFound("User not found", "USER_NOT_FOUND");
    if (!body.success) throw badRequest("disabled must be a boolean", "INVALID_USER");
    if (userId.data === admin.id && body.data.disabled) throw badRequest("An Admin cannot disable their own User", "CANNOT_DISABLE_SELF");
    const result = await pool.query("UPDATE users SET disabled_at=CASE WHEN $2 THEN now() ELSE NULL END WHERE id=$1 RETURNING username", [userId.data, body.data.disabled]);
    if (!result.rowCount) throw notFound("User not found", "USER_NOT_FOUND");
    if (body.data.disabled) await pool.query("DELETE FROM sessions WHERE user_id=$1", [userId.data]);
    await audit(pool, { ...actor(request), action: body.data.disabled ? "user.disable" : "user.enable", detail: result.rows[0].username, result: "success" });
    return reply.code(204).send();
  });

  app.post<{ Params: { userId: string } }>("/api/admin/users/:userId/reset-password", async (request, reply) => {
    requireAdmin(request);
    const userId = uuid.safeParse(request.params.userId);
    const body = z.object({ password }).safeParse(request.body);
    if (!userId.success) throw notFound("User not found", "USER_NOT_FOUND");
    if (!body.success) throw badRequest(body.error.issues[0].message, "WEAK_PASSWORD");
    const result = await pool.query("UPDATE users SET password_hash=$2, must_change_password=true WHERE id=$1 RETURNING username", [userId.data, await hashPassword(body.data.password)]);
    if (!result.rowCount) throw notFound("User not found", "USER_NOT_FOUND");
    await pool.query("DELETE FROM sessions WHERE user_id=$1", [userId.data]);
    await audit(pool, { ...actor(request), action: "user.password_reset", detail: result.rows[0].username, result: "success" });
    return reply.code(204).send();
  });

  app.delete<{ Params: { userId: string } }>("/api/admin/users/:userId", async (request, reply) => {
    const admin = requireAdmin(request);
    const userId = uuid.safeParse(request.params.userId);
    if (!userId.success) throw notFound("User not found", "USER_NOT_FOUND");
    if (userId.data === admin.id) throw badRequest("An Admin cannot delete their own User", "CANNOT_DELETE_SELF");
    const result = await pool.query("DELETE FROM users WHERE id=$1 RETURNING username", [userId.data]);
    if (!result.rowCount) throw notFound("User not found", "USER_NOT_FOUND");
    await audit(pool, { ...actor(request), action: "user.delete", detail: result.rows[0].username, result: "success" });
    return reply.code(204).send();
  });
}
