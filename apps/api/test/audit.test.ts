import { afterAll, beforeAll, expect, test } from "vitest";
import { startHarness, type Harness, type ApiClient } from "./harness.js";

let h: Harness;
let admin: ApiClient;
let alice: ApiClient & { id: string };
let bob: ApiClient & { id: string };
let c1: string;
let c2: string;
const query = async (q: Record<string, string>) => (await admin.get("/api/admin/audit", { query: q })).json();

beforeAll(async () => {
  h = await startHarness();
  admin = await h.admin();
  alice = await h.user(admin, "alice");
  bob = await h.user(admin, "bob");
  c1 = await h.connection(admin, { name: "one", grants: [[alice, "read-write"], [bob, "read-write"]] });
  c2 = await h.connection(admin, { name: "two", grants: [[alice, "read-write"]] });
  await alice.post(`/api/connections/${c1}/folders`, { path: "", name: "from-alice" });
  await bob.post(`/api/connections/${c1}/folders`, { path: "", name: "from-bob" });
  await alice.post(`/api/connections/${c2}/folders`, { path: "", name: "on-two" });
  await h.client().login("alice", "wrong-password-123");
});
afterAll(async () => { await h.close(); });

test("administration is recorded: users, grants, connections, host keys, sign-ins", async () => {
  const actions = new Set((await query({ limit: "500" })).entries.map((e: any) => e.action));
  for (const action of ["login", "user.create", "password.change", "connection.create", "connection.test", "connection.confirm_host_key", "grant.set", "mkdir"]) expect(actions).toContain(action);
  const failed = (await query({ action: "login", result: "failed" })).entries;
  expect(failed[0]).toMatchObject({ username: "alice", result: "failed" });
  await admin.patch(`/api/admin/users/${bob.id}`, { disabled: true });
  await admin.patch(`/api/connections/${c2}`, { name: "two-renamed" });
  await admin.delete(`/api/connections/${c2}`);
  const later = new Set((await query({ limit: "500" })).entries.map((e: any) => e.action));
  for (const action of ["user.disable", "connection.update", "connection.delete"]) expect(later).toContain(action);
  expect(JSON.stringify((await query({ limit: "500" })).entries)).not.toMatch(/user-password|temporary-password|"pass"/);
});

test("file operations carry user, connection, path, time and outcome", async () => {
  const mkdirs = (await query({ action: "mkdir", connectionId: c1 })).entries;
  expect(mkdirs.map((e: any) => [e.username, e.path, e.result, e.connectionName])).toEqual([["bob", "from-bob", "success", "one"], ["alice", "from-alice", "success", "one"]]);
  expect(new Date(mkdirs[0].createdAt).getTime()).toBeGreaterThan(Date.now() - 60_000);
});

test("filters by user, connection, action and date range", async () => {
  expect((await query({ username: "alice", action: "mkdir" })).total).toBe(2);
  expect((await query({ userId: bob.id, action: "mkdir" })).entries.map((e: any) => e.path)).toEqual(["from-bob"]);
  expect((await query({ connectionId: c1, action: "mkdir" })).total).toBe(2);
  expect((await query({ action: "connection" })).entries.every((e: any) => e.action.startsWith("connection."))).toBe(true);
  expect((await query({ from: new Date(Date.now() + 60_000).toISOString() })).total).toBe(0);
  expect((await query({ to: new Date(Date.now() - 3_600_000).toISOString() })).total).toBe(0);
  const page = await query({ limit: "2", offset: "1" });
  expect(page.entries).toHaveLength(2);
  expect(page.total).toBeGreaterThan(5);
  expect((await admin.get("/api/admin/audit", { query: { userId: "nope" } })).statusCode).toBe(400);
});

test("only Admins can read the audit log", async () => {
  expect((await alice.get("/api/admin/audit")).statusCode).toBe(403);
  expect((await h.client().get("/api/admin/audit")).statusCode).toBe(401);
});
