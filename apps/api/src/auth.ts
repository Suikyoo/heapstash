import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import argon2 from "argon2";
import { randomBytes, createHash, timingSafeEqual } from "node:crypto";
import type { AppConfig } from "./config.js";
import { AppError, badRequest, forbidden, unauthenticated } from "./errors.js";
import { audit } from "./audit.js";

export type SessionUser = { id: string; username: string; isAdmin: boolean; mustChangePassword: boolean };

declare module "fastify" {
  interface FastifyRequest {
    user: SessionUser | null;
    sessionId: string | null;
    csrfToken: string | null;
  }
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const PASSWORD_CHANGE_PATHS = new Set(["/api/auth/session", "/api/auth/logout", "/api/auth/password"]);
let dummyHash: Promise<string> | undefined;

export const hashPassword = (password: string) => argon2.hash(password, { type: argon2.argon2id });

/** Seeds the first Admin when the users table is empty. Safe under concurrent starts. */
export async function ensureFirstAdmin(pool: Pool, config: AppConfig): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(48532715)");
    const existing = await client.query("SELECT 1 FROM users LIMIT 1");
    if (!existing.rowCount) {
      if (!config.adminUsername || !config.adminBootstrapPassword) {
        throw new Error("ADMIN_USERNAME and ADMIN_BOOTSTRAP_PASSWORD are required to create the first Admin");
      }
      await client.query("INSERT INTO users (username,password_hash,is_admin,must_change_password) VALUES ($1,$2,true,true)",
        [config.adminUsername, await hashPassword(config.adminBootstrapPassword)]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function requireUser(request: FastifyRequest): SessionUser {
  if (!request.user) throw unauthenticated();
  return request.user;
}

export function requireAdmin(request: FastifyRequest): SessionUser {
  const user = requireUser(request);
  if (!user.isAdmin) throw forbidden("Admin access required", "ADMIN_REQUIRED");
  return user;
}

export function registerAuth(app: FastifyInstance, pool: Pool, config: AppConfig): void {
  // Same attributes for set and clear; Max-Age follows the server idle window so the browser keeps the cookie as long as the server honours the session.
  const cookieOptions = { path: "/", httpOnly: true, sameSite: "lax", secure: config.cookieSecure } as const;
  const sessionCookieOptions = { ...cookieOptions, maxAge: Math.ceil(config.sessionIdleMs / 1000) };
  app.decorateRequest("user", null);
  app.decorateRequest("sessionId", null);
  app.decorateRequest("csrfToken", null);

  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0];
    if (!path.startsWith("/api/")) return;
    const token = request.cookies.session;
    if (token) {
      const found = await pool.query(
        `UPDATE sessions s SET last_seen_at = now() FROM users u
         WHERE s.id = $1 AND u.id = s.user_id AND u.disabled_at IS NULL
           AND s.last_seen_at > now() - ($2::bigint * interval '1 millisecond')
         RETURNING s.id, s.csrf_token, u.id AS user_id, u.username, u.is_admin, u.must_change_password`,
        [hashToken(token), config.sessionIdleMs]);
      const row = found.rows[0];
      if (row) {
        request.user = { id: row.user_id, username: row.username, isAdmin: row.is_admin, mustChangePassword: row.must_change_password };
        request.sessionId = row.id;
        request.csrfToken = row.csrf_token;
        reply.setCookie("session", token, sessionCookieOptions); // sliding: refresh with last_seen_at
      } else {
        await pool.query("DELETE FROM sessions WHERE id=$1", [hashToken(token)]);
      }
    }
    if (path === "/api/auth/login" || path === "/api/health") return;
    if (!request.user) throw unauthenticated(token ? "Session expired, sign in again" : "Sign in required");
    if (!SAFE_METHODS.has(request.method)) {
      const supplied = request.headers["x-csrf-token"];
      const a = Buffer.from(typeof supplied === "string" ? supplied : "");
      const b = Buffer.from(request.csrfToken ?? "");
      if (a.length !== b.length || !timingSafeEqual(a, b)) throw forbidden("Invalid CSRF token", "CSRF_INVALID");
    }
    if (request.user.mustChangePassword && !PASSWORD_CHANGE_PATHS.has(path)) {
      throw forbidden("Change your password before continuing", "PASSWORD_CHANGE_REQUIRED");
    }
  });

  const sessionPayload = (user: SessionUser, csrfToken: string) => ({ user, csrfToken, minPasswordLength: config.minPasswordLength });

  app.post<{ Body: { username?: string; password?: string } }>("/api/auth/login", async (request, reply) => {
    const username = typeof request.body?.username === "string" ? request.body.username.trim() : "";
    const password = typeof request.body?.password === "string" ? request.body.password : "";
    if (!username || !password) throw badRequest("Username and password are required", "INVALID_CREDENTIALS");
    const ip = request.ip;

    const failures = await pool.query(
      `SELECT count(*) FILTER (WHERE username = $1) AS by_user, count(*) FILTER (WHERE ip = $2) AS by_ip
       FROM audit_log WHERE action='login' AND result='failed' AND created_at > now() - ($3::bigint * interval '1 millisecond')`,
      [username, ip, config.loginWindowMs]);
    if (Number(failures.rows[0].by_user) >= config.loginMaxFailures || Number(failures.rows[0].by_ip) >= config.loginMaxFailures * 4) {
      await audit(pool, { username, ip, action: "login", result: "denied", detail: "rate limited" });
      reply.header("Retry-After", String(Math.ceil(config.loginWindowMs / 1000)));
      throw new AppError(429, "TOO_MANY_ATTEMPTS", "Too many failed sign-in attempts. Try again later.");
    }

    const found = await pool.query("SELECT id, username, password_hash, is_admin, disabled_at, must_change_password FROM users WHERE username=$1", [username]);
    const user = found.rows[0];
    dummyHash ??= hashPassword("heapstash-dummy-password");
    const valid = await argon2.verify(user?.password_hash ?? await dummyHash, password).catch(() => false);
    if (!user || !valid || user.disabled_at) {
      await audit(pool, { userId: user?.id, username, ip, action: "login", result: "failed" });
      throw unauthenticated("Invalid username or password");
    }

    const token = randomBytes(32).toString("base64url");
    const csrf = randomBytes(32).toString("base64url");
    await pool.query("DELETE FROM sessions WHERE user_id=$1 AND last_seen_at <= now() - ($2::bigint * interval '1 millisecond')", [user.id, config.sessionIdleMs]);
    await pool.query("INSERT INTO sessions(id,user_id,csrf_token) VALUES($1,$2,$3)", [hashToken(token), user.id, csrf]);
    await audit(pool, { userId: user.id, username, ip, action: "login", result: "success" });
    reply.setCookie("session", token, sessionCookieOptions);
    return sessionPayload({ id: user.id, username: user.username, isAdmin: user.is_admin, mustChangePassword: user.must_change_password }, csrf);
  });

  app.post("/api/auth/logout", async (request, reply) => {
    if (request.sessionId) await pool.query("DELETE FROM sessions WHERE id=$1", [request.sessionId]);
    await audit(pool, { userId: request.user?.id, username: request.user?.username, ip: request.ip, action: "logout", result: "success" });
    reply.clearCookie("session", cookieOptions);
    return reply.code(204).send();
  });

  app.get("/api/auth/session", async (request) => sessionPayload(requireUser(request), request.csrfToken!));

  app.post<{ Body: { currentPassword?: string; newPassword?: string } }>("/api/auth/password", async (request, reply) => {
    const user = requireUser(request);
    const { currentPassword, newPassword } = request.body ?? {};
    if (typeof currentPassword !== "string" || typeof newPassword !== "string" || !currentPassword) throw badRequest("Current and new password are required", "INVALID_PASSWORD_CHANGE");
    if (newPassword.length < config.minPasswordLength) throw badRequest(`New password must be at least ${config.minPasswordLength} characters`, "WEAK_PASSWORD");
    if (newPassword === currentPassword) throw badRequest("New password must differ from the current password", "WEAK_PASSWORD");
    const row = (await pool.query("SELECT password_hash FROM users WHERE id=$1", [user.id])).rows[0];
    if (!await argon2.verify(row.password_hash, currentPassword).catch(() => false)) {
      await audit(pool, { userId: user.id, username: user.username, ip: request.ip, action: "password.change", result: "failed" });
      throw forbidden("Current password is incorrect", "INVALID_PASSWORD");
    }
    await pool.query("UPDATE users SET password_hash=$1, must_change_password=false WHERE id=$2", [await hashPassword(newPassword), user.id]);
    await pool.query("DELETE FROM sessions WHERE user_id=$1 AND id<>$2", [user.id, request.sessionId]);
    await audit(pool, { userId: user.id, username: user.username, ip: request.ip, action: "password.change", result: "success" });
    return reply.code(204).send();
  });
}
