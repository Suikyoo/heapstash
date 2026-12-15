import { afterAll, beforeAll, expect, test } from "vitest";
import { startHarness, type Harness, type ApiClient } from "./harness.js";

let h: Harness;
let admin: ApiClient;
beforeAll(async () => { h = await startHarness(); admin = await h.admin(); await h.remote.write(`${h.folder}/hello.txt`, "hello"); });
afterAll(async () => { await h.close(); });

test("Users see only Connections with an active Grant, with their level", async () => {
  const ann = await h.user(admin, "ann");
  const open = await h.connection(admin, { name: "open", grants: [[ann, "read-only"]] });
  const hidden = await h.connection(admin, { name: "hidden", grants: [[ann, "none"]] });
  const never = await h.connection(admin, { name: "never" });
  const list = (await ann.get("/api/connections")).json();
  expect(list.map((c: any) => [c.name, c.level])).toEqual([["open", "read-only"]]);
  expect(JSON.stringify(list)).not.toMatch(/credential/i);
  for (const id of [hidden, never]) {
    const response = await ann.get(`/api/connections/${id}/entries`);
    expect([response.statusCode, response.json().code]).toEqual([403, "NO_GRANT"]);
    expect((await ann.get(`/api/connections/${id}`)).statusCode).toBe(403);
  }
  expect((await ann.get(`/api/connections/${open}/entries`)).json().entries.map((e: any) => e.name)).toEqual(["hello.txt"]);
  expect((await ann.get("/api/connections/00000000-0000-0000-0000-000000000000/entries")).statusCode).toBe(404);
});

test("the Admin can read and update the User-by-Connection matrix", async () => {
  const ben = await h.user(admin, "ben");
  const id = await h.connection(admin, { name: "matrix-conn" });
  expect((await admin.put(`/api/connections/${id}/grants/${ben.id}`, { level: "read-write" })).json()).toMatchObject({ userId: ben.id, connectionId: id, level: "read-write" });
  const matrix = (await admin.get("/api/admin/grants")).json();
  expect(matrix.users.map((u: any) => u.username)).toContain("ben");
  expect(matrix.connections.map((c: any) => c.name)).toContain("matrix-conn");
  expect(matrix.grants).toContainEqual({ userId: ben.id, connectionId: id, level: "read-write" });
  await admin.put(`/api/connections/${id}/grants/${ben.id}`, { level: "read-only" });
  expect((await admin.get("/api/admin/grants")).json().grants).toContainEqual({ userId: ben.id, connectionId: id, level: "read-only" });
  expect((await ben.get("/api/admin/grants")).statusCode).toBe(403);
  expect((await ben.put(`/api/connections/${id}/grants/${ben.id}`, { level: "read-write" })).statusCode).toBe(403);
  expect((await admin.put(`/api/connections/${id}/grants/${ben.id}`, { level: "owner" })).statusCode).toBe(400);
  expect((await admin.put(`/api/connections/${id}/grants/00000000-0000-0000-0000-000000000000`, { level: "none" })).json().code).toBe("USER_NOT_FOUND");
  expect((await admin.put(`/api/connections/00000000-0000-0000-0000-000000000000/grants/${ben.id}`, { level: "none" })).json().code).toBe("CONNECTION_NOT_FOUND");
});

test("Grant changes take effect on the very next request", async () => {
  const cat = await h.user(admin, "cat");
  const id = await h.connection(admin, { grants: [[cat, "read-write"]] });
  expect((await cat.post(`/api/connections/${id}/folders`, { path: "", name: "first" })).statusCode).toBe(201);
  await admin.put(`/api/connections/${id}/grants/${cat.id}`, { level: "read-only" });
  expect((await cat.post(`/api/connections/${id}/folders`, { path: "", name: "second" })).statusCode).toBe(403);
  expect((await cat.get(`/api/connections/${id}/entries`)).statusCode).toBe(200);
  await admin.put(`/api/connections/${id}/grants/${cat.id}`, { level: "none" });
  expect((await cat.get(`/api/connections/${id}/entries`)).statusCode).toBe(403);
  expect((await cat.get("/api/connections")).json()).toEqual([]);
});

test("a read-only User cannot write by any route, and the attempts are audited as denied", async () => {
  const dan = await h.user(admin, "dan");
  const id = await h.connection(admin, { grants: [[dan, "read-only"]] });
  const base = `/api/connections/${id}`;
  const attempts = [
    dan.post(`${base}/folders`, { path: "", name: "nope" }),
    dan.post(`${base}/entries/rename`, { path: "hello.txt", newName: "bye.txt" }),
    dan.post(`${base}/entries/move`, { paths: ["hello.txt"], destination: "" }),
    dan.post(`${base}/entries/delete`, { paths: ["hello.txt"] }),
    dan.request("POST", `${base}/upload`, Buffer.from("x"), { query: { name: "u.txt" }, headers: { "content-type": "application/octet-stream" } }),
  ];
  for (const response of await Promise.all(attempts)) expect([response.statusCode, response.json().code]).toEqual([403, "NO_GRANT"]);
  expect(await h.remote.list(h.folder)).toContain("hello.txt");
  const denied = (await h.pool.query("SELECT action FROM audit_log WHERE result='denied' AND username='dan' ORDER BY id")).rows.map(r => r.action);
  expect(denied.sort()).toEqual(["delete", "mkdir", "move", "rename", "upload"]);
});
