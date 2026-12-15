import { afterAll, beforeAll, expect, test } from "vitest";
import { startHarness, type Harness, type ApiClient } from "./harness.js";

let h: Harness;
let admin: ApiClient;
beforeAll(async () => { h = await startHarness(); admin = await h.admin(); });
afterAll(async () => { await h.close(); });

test("only an Admin can manage Users", async () => {
  const bob = await h.user(admin, "bob");
  for (const [method, url, body] of [
    ["GET", "/api/admin/users"], ["POST", "/api/admin/users", { username: "x", password: "long-enough-password" }],
    ["PATCH", `/api/admin/users/${bob.id}`, { disabled: true }], ["POST", `/api/admin/users/${bob.id}/reset-password`, { password: "long-enough-password" }],
    ["DELETE", `/api/admin/users/${bob.id}`],
  ] as const) {
    const response = await bob.request(method, url, body);
    expect([method, url, response.statusCode, response.json().code]).toEqual([method, url, 403, "ADMIN_REQUIRED"]);
  }
  expect((await h.client().get("/api/admin/users")).statusCode).toBe(401);
});

test("a created User must change the temporary password and duplicates are refused", async () => {
  const created = await admin.post("/api/admin/users", { username: "carol", password: "temporary-password-1" });
  expect(created.statusCode).toBe(201);
  expect(created.json()).toMatchObject({ username: "carol", isAdmin: false, mustChangePassword: true });
  expect(created.body).not.toContain("password_hash");
  expect((await admin.post("/api/admin/users", { username: "carol", password: "temporary-password-1" })).json().code).toBe("USERNAME_EXISTS");
  expect((await admin.post("/api/admin/users", { username: "dave", password: "short" })).statusCode).toBe(400);
  const carol = h.client();
  expect((await carol.login("carol", "temporary-password-1")).json().user.mustChangePassword).toBe(true);
  expect((await carol.get("/api/connections")).json().code).toBe("PASSWORD_CHANGE_REQUIRED");
});

test("a disabled User loses an existing session on the next request and cannot sign in", async () => {
  const erin = await h.user(admin, "erin");
  expect((await erin.get("/api/connections")).statusCode).toBe(200);
  expect((await admin.patch(`/api/admin/users/${erin.id}`, { disabled: true })).statusCode).toBe(204);
  expect((await erin.get("/api/connections")).statusCode).toBe(401);
  expect((await h.client().login("erin", "user-password-12345")).statusCode).toBe(401);
  expect((await admin.patch(`/api/admin/users/${erin.id}`, { disabled: false })).statusCode).toBe(204);
  expect((await h.client().login("erin", "user-password-12345")).statusCode).toBe(200);
});

test("resetting a password ends sessions and forces a change on next sign-in", async () => {
  const frank = await h.user(admin, "frank");
  expect((await admin.post(`/api/admin/users/${frank.id}/reset-password`, { password: "short" })).statusCode).toBe(400);
  expect((await admin.post(`/api/admin/users/${frank.id}/reset-password`, { password: "reset-password-123" })).statusCode).toBe(204);
  expect((await frank.get("/api/connections")).statusCode).toBe(401);
  expect((await h.client().login("frank", "user-password-12345")).statusCode).toBe(401);
  const again = h.client();
  const login = await again.login("frank", "reset-password-123");
  expect(login.json().user.mustChangePassword).toBe(true);
  expect((await again.get("/api/connections")).statusCode).toBe(403);
});

test("deleting a User removes them and their sessions; Admins cannot disable or delete themselves", async () => {
  const gina = await h.user(admin, "gina");
  expect((await admin.delete(`/api/admin/users/${gina.id}`)).statusCode).toBe(204);
  expect((await gina.get("/api/connections")).statusCode).toBe(401);
  expect((await admin.delete(`/api/admin/users/${gina.id}`)).statusCode).toBe(404);
  const me = (await admin.get("/api/auth/session")).json().user.id;
  expect((await admin.patch(`/api/admin/users/${me}`, { disabled: true })).json().code).toBe("CANNOT_DISABLE_SELF");
  expect((await admin.delete(`/api/admin/users/${me}`)).json().code).toBe("CANNOT_DELETE_SELF");
  expect((await admin.patch("/api/admin/users/not-a-uuid", { disabled: true })).statusCode).toBe(404);
});
