import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { inject } from "vitest";
import { startHarness, type Harness, type ApiClient } from "./harness.js";

let h: Harness;
let admin: ApiClient;
beforeAll(async () => { h = await startHarness(); admin = await h.admin(); });
afterAll(async () => { await h.close(); });

const newConnection = (overrides: Record<string, unknown> = {}) => admin.post("/api/connections", {
  name: `c-${Math.random().toString(36).slice(2, 8)}`, host: "127.0.0.1", port: inject("sftpPort"), username: "user",
  rootPath: h.folder, credential: { type: "password", value: "pass" }, ...overrides,
});

describe("adding and trusting a Connection", () => {
  test("credentials are encrypted at rest and never returned", async () => {
    const created = await newConnection({ credential: { type: "password", value: "super-secret-pass-xyz" } });
    expect(created.statusCode).toBe(201);
    const id = created.json().id;
    const payloads = [created.body, (await admin.get("/api/admin/connections")).body, (await admin.patch(`/api/connections/${id}`, { name: "renamed-" + id.slice(0, 4) })).body];
    for (const body of payloads) expect(body).not.toMatch(/super-secret|credential|ciphertext/i);
    const row = (await h.pool.query("SELECT * FROM connections WHERE id=$1", [id])).rows[0];
    expect(JSON.stringify(row)).not.toContain("super-secret");
    expect(row.credential_ciphertext).toBeTruthy();
    const second = (await newConnection({ credential: { type: "password", value: "super-secret-pass-xyz" } })).json().id;
    const row2 = (await h.pool.query("SELECT * FROM connections WHERE id=$1", [second])).rows[0];
    expect(row2.credential_nonce).not.toEqual(row.credential_nonce);
    expect(row2.credential_ciphertext).not.toEqual(row.credential_ciphertext);
  });

  test("the first host key must be confirmed before the Connection works", async () => {
    const user = await h.user(admin, "reader1");
    const id = (await newConnection()).json().id;
    await admin.put(`/api/connections/${id}/grants/${user.id}`, { level: "read-write" });

    const refused = await user.get(`/api/connections/${id}/entries`);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: "HOST_KEY_UNCONFIRMED" });
    expect(refused.json().fingerprint).toMatch(/^SHA256:/);

    const probe = (await admin.post(`/api/connections/${id}/test`)).json();
    expect(probe).toMatchObject({ connected: false, code: "HOST_KEY_UNCONFIRMED", hostKeyStatus: "unconfirmed", pinnedFingerprint: null });
    expect(probe.fingerprint).toBe(refused.json().fingerprint);

    const wrong = await admin.post(`/api/connections/${id}/confirm-host-key`, { fingerprint: "SHA256:" + "A".repeat(43) });
    expect(wrong.json().code).toBe("FINGERPRINT_MISMATCH");
    expect((await user.get(`/api/connections/${id}/entries`)).statusCode).toBe(409);

    expect((await admin.post(`/api/connections/${id}/confirm-host-key`, { fingerprint: probe.fingerprint })).statusCode).toBe(200);
    expect((await user.get(`/api/connections/${id}/entries`)).statusCode).toBe(200);
    expect((await admin.post(`/api/connections/${id}/test`)).json()).toMatchObject({ connected: true, hostKeyStatus: "trusted" });
  });

  test("test never authenticates against an unconfirmed server, and reports bad credentials once the key is trusted", async () => {
    const bad = (await newConnection({ credential: { type: "password", value: "wrong" } })).json().id;
    const first = (await admin.post(`/api/connections/${bad}/test`)).json();
    // Stops at the host key: the (wrong) credential was never offered to the server.
    expect(first).toMatchObject({ connected: false, code: "HOST_KEY_UNCONFIRMED", hostKeyStatus: "unconfirmed" });
    await admin.post(`/api/connections/${bad}/confirm-host-key`, { fingerprint: first.fingerprint });
    expect((await admin.post(`/api/connections/${bad}/test`)).json()).toMatchObject({ connected: false, code: "REMOTE_AUTH_FAILED", hostKeyStatus: "trusted" });
    const down = await newConnection({ port: 1 });
    expect((await admin.post(`/api/connections/${down.json().id}/test`)).json()).toMatchObject({ connected: false, code: "REMOTE_UNREACHABLE" });
  });

  test("private keys (with or without passphrase handling) authenticate", async () => {
    const id = await h.connection(admin, { credential: { type: "privateKey", value: inject("sshPrivateKey") } });
    expect((await admin.post(`/api/connections/${id}/test`)).json()).toMatchObject({ connected: true, hostKeyStatus: "trusted" });
  });

  test("a changed host key blocks access until an Admin re-confirms", async () => {
    const user = await h.user(admin, "reader2");
    const id = await h.connection(admin, { grants: [[user, "read-only"]] });
    expect((await user.get(`/api/connections/${id}/entries`)).statusCode).toBe(200);
    await h.pool.query("UPDATE connections SET host_key_fingerprint=$2 WHERE id=$1", [id, "SHA256:" + "B".repeat(43)]);
    // existing pooled sessions are dropped when the pin changes through the API; simulate the server key changing by editing credentials
    await admin.patch(`/api/connections/${id}`, { credential: { type: "password", value: "pass" } });
    const blocked = await user.get(`/api/connections/${id}/entries`);
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().code).toBe("HOST_KEY_CHANGED");
    const probe = (await admin.post(`/api/connections/${id}/test`)).json();
    expect(probe.hostKeyStatus).toBe("changed");
    await admin.post(`/api/connections/${id}/confirm-host-key`, { fingerprint: probe.fingerprint });
    expect((await user.get(`/api/connections/${id}/entries`)).statusCode).toBe(200);
  });
});

describe("maintaining a Connection", () => {
  test("Admin can edit settings and rotate credentials; changing the host clears the pin", async () => {
    const id = await h.connection(admin);
    const edited = await admin.patch(`/api/connections/${id}`, { rootPath: `${h.folder}/`, name: "edited-name" });
    expect(edited.json()).toMatchObject({ name: "edited-name", rootPath: h.folder });
    expect(edited.json().hostKeyFingerprint).toMatch(/^SHA256:/);
    expect((await admin.patch(`/api/connections/${id}`, { credential: { type: "password", value: "wrong" } })).statusCode).toBe(200);
    expect((await admin.post(`/api/connections/${id}/test`)).json()).toMatchObject({ connected: false, code: "REMOTE_AUTH_FAILED" });
    expect((await admin.patch(`/api/connections/${id}`, { credential: { type: "password", value: "pass" } })).statusCode).toBe(200);
    expect((await admin.post(`/api/connections/${id}/test`)).json().connected).toBe(true);
    const moved = await admin.patch(`/api/connections/${id}`, { host: "localhost" });
    expect(moved.json().hostKeyFingerprint).toBeNull();
    expect((await admin.patch(`/api/connections/${id}`, {})).statusCode).toBe(400);
    expect((await admin.patch(`/api/connections/${id}`, { rootPath: "relative/../x" })).statusCode).toBe(400);
  });

  test("names are unique, only Admins maintain Connections, delete removes it", async () => {
    const user = await h.user(admin, "reader3");
    const a = (await newConnection({ name: "dup-name" })).json().id;
    expect((await newConnection({ name: "dup-name" })).json().code).toBe("CONNECTION_NAME_EXISTS");
    expect((await user.post("/api/connections", {})).statusCode).toBe(403);
    expect((await user.patch(`/api/connections/${a}`, { name: "x" })).statusCode).toBe(403);
    expect((await user.delete(`/api/connections/${a}`)).statusCode).toBe(403);
    expect((await user.post(`/api/connections/${a}/test`)).statusCode).toBe(403);
    expect((await admin.delete(`/api/connections/${a}`)).statusCode).toBe(204);
    expect((await admin.delete(`/api/connections/${a}`)).statusCode).toBe(404);
    expect((await admin.get("/api/admin/connections")).json().map((c: any) => c.id)).not.toContain(a);
  });
});
