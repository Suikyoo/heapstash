import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { Pool } from "pg";
import { inject } from "vitest";
import { ADMIN_PASSWORD, BOOTSTRAP_PASSWORD, startHarness, type Harness } from "./harness.js";
import { ensureFirstAdmin } from "../src/auth.js";
import { loadConfig } from "../src/config.js";

let h: Harness;
beforeAll(async () => { h = await startHarness({ loginMaxFailures: 50, cookieSecure: true }); });
afterAll(async () => { await h.close(); });

const auditRows = async (action: string) => (await h.pool.query("SELECT * FROM audit_log WHERE action=$1 ORDER BY id", [action])).rows;

describe("bootstrap Admin", () => {
  test("is seeded on an empty database and must change the bootstrap password", async () => {
    const c = h.client();
    const login = await c.login("admin", BOOTSTRAP_PASSWORD);
    expect(login.statusCode).toBe(200);
    expect(login.json().user).toMatchObject({ username: "admin", isAdmin: true, mustChangePassword: true });

    const blocked = await c.get("/api/connections");
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().code).toBe("PASSWORD_CHANGE_REQUIRED");
    expect((await c.get("/api/admin/users")).statusCode).toBe(403);

    expect((await c.post("/api/auth/password", { currentPassword: BOOTSTRAP_PASSWORD, newPassword: ADMIN_PASSWORD })).statusCode).toBe(204);
    const again = h.client();
    expect((await again.login("admin", ADMIN_PASSWORD)).json().user.mustChangePassword).toBe(false);
    expect((await again.get("/api/connections")).statusCode).toBe(200);
    expect((await h.client().login("admin", BOOTSTRAP_PASSWORD)).statusCode).toBe(401);
  });

  test("is not re-seeded when Users already exist", async () => {
    const before = (await h.pool.query("SELECT count(*)::int AS n FROM users")).rows[0].n;
    await ensureFirstAdmin(h.pool, { ...h.config, adminUsername: "second", adminBootstrapPassword: "another-password-1" });
    expect((await h.pool.query("SELECT count(*)::int AS n FROM users")).rows[0].n).toBe(before);
  });

  test("API refuses to boot on an empty database without bootstrap credentials", async () => {
    const empty = await startHarness({ adminUsername: undefined, adminBootstrapPassword: undefined }, { skipSeed: true }).catch(e => e);
    // harness seeds via ensureFirstAdmin only when not skipped; call it directly like server.ts does
    const pool = (empty as Harness).pool as Pool;
    await expect(ensureFirstAdmin(pool, loadConfig({}))).rejects.toThrow(/ADMIN_USERNAME/);
    await (empty as Harness).close();
  });

  test("concurrent starts seed exactly one Admin", async () => {
    const racing = await startHarness({}, { skipSeed: true });
    await Promise.all([1, 2, 3, 4].map(() => ensureFirstAdmin(racing.pool, racing.config)));
    expect((await racing.pool.query("SELECT count(*)::int AS n FROM users")).rows[0].n).toBe(1);
    await racing.close();
  });
});

describe("sessions", () => {
  test("cookie is HttpOnly, SameSite=Lax and Secure when configured, and the token is not stored in clear", async () => {
    const response = await h.client().login("admin", ADMIN_PASSWORD);
    const cookie = response.cookies.find(c => c.name === "session")!;
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax", secure: true, path: "/" });
    const stored = (await h.pool.query("SELECT id FROM sessions")).rows.map(r => r.id);
    expect(stored).not.toContain(cookie.value);
  });

  test("state-changing requests need the CSRF token; reads do not", async () => {
    const admin = await h.admin();
    const body = { username: "csrf-user", password: "temporary-password-1" };
    expect((await admin.post("/api/admin/users", body, { csrf: null })).json().code).toBe("CSRF_INVALID");
    expect((await admin.post("/api/admin/users", body, { csrf: "wrong" })).statusCode).toBe(403);
    expect((await admin.post("/api/admin/users", body)).statusCode).toBe(201);
    expect((await admin.get("/api/admin/users")).statusCode).toBe(200);
  });

  test("unauthenticated requests get 401", async () => {
    const response = await h.client().get("/api/connections");
    expect(response.statusCode).toBe(401);
    expect(response.json().code).toBe("UNAUTHENTICATED");
  });

  test("sign out ends the session", async () => {
    const c = await h.admin();
    expect((await c.post("/api/auth/logout")).statusCode).toBe(204);
    expect((await c.get("/api/connections")).statusCode).toBe(401);
  });

  test("password change needs the current password and the minimum length", async () => {
    const c = await h.admin();
    expect((await c.post("/api/auth/password", { currentPassword: "wrong-password-123", newPassword: "a-new-password-123" })).json().code).toBe("INVALID_PASSWORD");
    expect((await c.post("/api/auth/password", { currentPassword: ADMIN_PASSWORD, newPassword: "short" })).json().code).toBe("WEAK_PASSWORD");
    expect((await c.post("/api/auth/password", { currentPassword: ADMIN_PASSWORD, newPassword: ADMIN_PASSWORD })).statusCode).toBe(400);
    expect((await c.post("/api/auth/password", { currentPassword: ADMIN_PASSWORD, newPassword: "a-new-password-123" })).statusCode).toBe(204);
    expect((await h.client().login("admin", ADMIN_PASSWORD)).statusCode).toBe(401);
    expect((await h.client().login("admin", "a-new-password-123")).statusCode).toBe(200);
    // restore for later tests
    const back = h.client(); await back.login("admin", "a-new-password-123");
    await back.post("/api/auth/password", { currentPassword: "a-new-password-123", newPassword: ADMIN_PASSWORD });
  });

  test("changing the password signs out the other sessions", async () => {
    const first = await h.admin();
    const second = h.client(); await second.login("admin", ADMIN_PASSWORD);
    await first.post("/api/auth/password", { currentPassword: ADMIN_PASSWORD, newPassword: "rotated-password-123" });
    expect((await second.get("/api/connections")).statusCode).toBe(401);
    expect((await first.get("/api/connections")).statusCode).toBe(200);
    await first.post("/api/auth/password", { currentPassword: "rotated-password-123", newPassword: ADMIN_PASSWORD });
  });
});

describe("audit of sign-ins and rate limiting", () => {
  test("successful and failed sign-ins are recorded; repeated failures are rate limited", async () => {
    const strict = await startHarness({ loginMaxFailures: 3 });
    const admin = await strict.admin();
    expect(admin.cookie).not.toBe("");
    for (let i = 0; i < 3; i++) expect((await strict.client().login("victim", "nope-nope-nope-1")).statusCode).toBe(401);
    const limited = await strict.client().login("victim", "nope-nope-nope-1");
    expect(limited.statusCode).toBe(429);
    expect(limited.json().code).toBe("TOO_MANY_ATTEMPTS");
    expect(limited.headers["retry-after"]).toBeDefined();
    const rows = (await strict.pool.query("SELECT username, result FROM audit_log WHERE action='login' ORDER BY id")).rows;
    expect(rows.map(r => r.username + ":" + r.result)).toEqual(["admin:success", "admin:success", "victim:failed", "victim:failed", "victim:failed", "victim:denied"]);
    // other usernames are unaffected; the right password for a locked name is still refused
    expect((await strict.client().login("admin", ADMIN_PASSWORD)).statusCode).toBe(200);
    expect((await strict.client().login("victim", "anything-at-all-1")).statusCode).toBe(429);
    await strict.close();
  });
});

describe("idle expiry", () => {
  test("a session expires after inactivity but stays alive while in use", async () => {
    const short = await startHarness({ sessionIdleMs: 1500 });
    const c = await short.admin();
    for (let i = 0; i < 3; i++) { await new Promise(r => setTimeout(r, 800)); expect((await c.get("/api/auth/session")).statusCode).toBe(200); }
    await new Promise(r => setTimeout(r, 2000));
    const expired = await c.get("/api/auth/session");
    expect(expired.statusCode).toBe(401);
    expect(expired.json().message).toMatch(/expired/i);
    await short.close();
  });
});

void inject;

describe("session cookie lifetime and password policy", () => {
  test("cookie Max-Age follows the idle window, refreshes while in use, and logout clears it with matching attributes", async () => {
    const h2 = await startHarness({ sessionIdleMs: 7 * 24 * 3600 * 1000 });
    const login = await h2.client().login("admin", BOOTSTRAP_PASSWORD);
    expect(login.cookies.find(c => c.name === "session")!.maxAge).toBe(7 * 24 * 3600);
    const c = await h2.admin();
    const refreshed = (await c.get("/api/auth/session")).cookies.find(x => x.name === "session")!;
    expect(refreshed).toMatchObject({ maxAge: 7 * 24 * 3600, httpOnly: true, sameSite: "Lax", path: "/" });
    const out = (await c.post("/api/auth/logout")).cookies.filter(x => x.name === "session");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ value: "", httpOnly: true, sameSite: "Lax", path: "/" });
    expect(out[0].expires!.getTime()).toBeLessThan(Date.now());
    await h2.close();
  });

  test("MIN_PASSWORD_LENGTH is read from the environment and reported in the session payload", async () => {
    expect(loadConfig({}).minPasswordLength).toBe(12);
    expect(loadConfig({ MIN_PASSWORD_LENGTH: "8" }).minPasswordLength).toBe(8);
    const h2 = await startHarness({ minPasswordLength: 8 });
    const c = await h2.admin();
    expect((await c.get("/api/auth/session")).json().minPasswordLength).toBe(8);
    expect((await c.post("/api/auth/password", { currentPassword: ADMIN_PASSWORD, newPassword: "short" })).json().code).toBe("WEAK_PASSWORD");
    expect((await c.post("/api/auth/password", { currentPassword: ADMIN_PASSWORD, newPassword: "eightlen" })).statusCode).toBe(204);
    await h2.close();
  });
});
