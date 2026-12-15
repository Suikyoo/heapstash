import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { inject } from "vitest";
import { startHarness, type Harness, type ApiClient } from "./harness.js";

let h: Harness;
let admin: ApiClient;
let user: ApiClient & { id: string };
let id: string;
const entries = async (query: Record<string, string> = {}, client: ApiClient = user) => client.get(`/api/connections/${id}/entries`, { query });

beforeAll(async () => {
  h = await startHarness({ sftpSessionCap: 2 });
  admin = await h.admin();
  user = await h.user(admin, "browser");
  id = await h.connection(admin, { grants: [[user, "read-write"]] });
  const f = h.folder;
  await h.remote.mkdir(`${f}/docs`);
  await h.remote.mkdir(`${f}/docs/deep`);
  await h.remote.write(`${f}/docs/deep/leaf.txt`, "leaf");
  await h.remote.write(`${f}/small.txt`, "1");
  await h.remote.write(`${f}/Big.bin`, Buffer.alloc(5000));
  await h.remote.write(`${f}/.heapstash-abcdef0123456789.part`, "partial upload");
  await h.remote.symlink("docs", `${f}/shortcut`);
  await h.remote.symlink("/", `${f}/escape`);            // points outside the Connection root (but inside the chroot)
  await h.remote.symlink("../../..", `${f}/dotdot-link`);
  await h.remote.write("/upload/outside-secret.txt", "secret");
});
afterAll(async () => { await h.close(); });

describe("listing and sorting", () => {
  test("lists name, size, modified and kind; folders first; links shown as links; partial uploads hidden", async () => {
    const body = (await entries()).json();
    expect(body.entries.map((e: any) => [e.name, e.kind])).toEqual([
      ["docs", "folder"], ["Big.bin", "file"], ["dotdot-link", "link"], ["escape", "link"], ["shortcut", "link"], ["small.txt", "file"],
    ]);
    const big = body.entries.find((e: any) => e.name === "Big.bin");
    expect(big.size).toBe(5000);
    expect(new Date(big.modifiedAt).getTime()).toBeGreaterThan(Date.now() - 3_600_000);
    expect(body).toMatchObject({ path: "", total: 6, offset: 0 });
  });

  test("sorts by size and modified time in both directions and pages server-side", async () => {
    const names = async (q: Record<string, string>) => (await entries(q)).json().entries.map((e: any) => e.name);
    expect((await names({ sort: "size", order: "desc" })).filter((n: string) => n.endsWith(".bin") || n.endsWith(".txt"))).toEqual(["Big.bin", "small.txt"]);
    expect((await names({ sort: "size", order: "asc" })).filter((n: string) => n.endsWith(".bin") || n.endsWith(".txt"))).toEqual(["small.txt", "Big.bin"]);
    expect((await names({ sort: "name", order: "desc" }))[0]).toBe("docs");
    expect(await names({ sort: "modified" })).toHaveLength(6);
    const page = (await entries({ limit: "2", offset: "2" })).json();
    expect(page.entries.map((e: any) => e.name)).toEqual(["dotdot-link", "escape"]);
    expect(page).toMatchObject({ total: 6, offset: 2, limit: 2 });
    expect((await entries({ sort: "colour" })).statusCode).toBe(400);
    expect((await entries({ limit: "9999" })).statusCode).toBe(400);
  });

  test("opens sub-folders and reports the path", async () => {
    const response = (await entries({ path: "docs/deep" })).json();
    expect(response).toMatchObject({ path: "docs/deep" });
    expect(response.entries.map((e: any) => e.name)).toEqual(["leaf.txt"]);
  });

  test("large folders are paged without loss", async () => {
    await h.remote.mkdir(`${h.folder}/many`);
    await Promise.all(Array.from({ length: 120 }, (_, i) => h.remote.write(`${h.folder}/many/f${String(i).padStart(3, "0")}.txt`, "x")));
    const seen: string[] = [];
    for (let offset = 0; offset < 120; offset += 50) seen.push(...(await entries({ path: "many", limit: "50", offset: String(offset) })).json().entries.map((e: any) => e.name));
    expect(seen).toHaveLength(120);
    expect(new Set(seen).size).toBe(120);
  });
});

describe("confinement", () => {
  test.each([["../outside"], ["docs/../../x"], ["/etc"], ["docs//deep"], ["./docs"], ["docs/.."], ["a\u0000b"]])("rejects path %j", async (path) => {
    const response = await entries({ path });
    expect([response.statusCode, response.json().code]).toEqual([400, "INVALID_PATH"]);
  });

  test("links are never followed, including links that point outside the root", async () => {
    for (const path of ["shortcut", "escape", "dotdot-link"]) {
      const response = await entries({ path });
      expect([path, response.statusCode, response.json().code]).toEqual([path, 400, "LINK_NOT_FOUND".replace("NOT_FOUND", "NOT_FOLLOWED")]);
    }
    for (const path of ["escape/outside-secret.txt", "escape/upload", "shortcut/deep", "dotdot-link/upload"]) {
      const response = await entries({ path });
      expect([path, response.statusCode]).toEqual([path, 400]);
    }
    const download = await user.get(`/api/connections/${id}/download`, { query: { path: "escape/outside-secret.txt" } });
    expect(download.statusCode).toBe(400);
    expect((await user.get(`/api/connections/${id}/download`, { query: { path: "shortcut" } })).statusCode).toBe(400);
  });

  test("write routes cannot escape through links either", async () => {
    const mk = await user.post(`/api/connections/${id}/folders`, { path: "escape", name: "pwned" });
    expect(mk.statusCode).toBe(400);
    expect(await h.remote.exists("/pwned")).toBe(false);
    const del = await user.post(`/api/connections/${id}/entries/delete`, { paths: ["escape/outside-secret.txt"] });
    expect(del.statusCode).toBe(400);
    expect((await h.remote.read("/upload/outside-secret.txt")).toString()).toBe("secret");
  });
});

describe("errors", () => {
  test("a missing folder is 404 and a file is not a folder", async () => {
    expect((await entries({ path: "nope" })).json().code).toBe("ENTRY_NOT_FOUND");
    expect((await entries({ path: "small.txt" })).json().code).toBe("NOT_A_FOLDER");
  });

  test("an unreachable server is 502 with a clear message", async () => {
    const down = await h.connection(admin, { pin: false, grants: [[user, "read-only"]] });
    await h.pool.query("UPDATE connections SET port=1, host_key_fingerprint=$2 WHERE id=$1", [down, "SHA256:" + "C".repeat(43)]);
    const response = await user.get(`/api/connections/${down}/entries`);
    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({ code: "REMOTE_UNREACHABLE" });
    expect(response.json().message).toMatch(/could not reach/i);
  });
});

describe("a busy Connection", () => {
  test("many concurrent requests over the session cap all complete", async () => {
    const responses = await Promise.all(Array.from({ length: 24 }, (_, i) => entries({ path: i % 2 ? "docs" : "" })));
    expect(responses.map(r => r.statusCode)).toEqual(Array(24).fill(200));
  });

  test("requests recover after the remote server drops all sessions", async () => {
    expect((await entries()).statusCode).toBe(200);
    execFileSync("docker", ["restart", inject("sftpContainer")]);
    let status = 0;
    for (let attempt = 0; attempt < 40 && status !== 200; attempt++) {
      status = (await entries()).statusCode;
      if (status !== 200) await new Promise(r => setTimeout(r, 1000));
    }
    expect(status).toBe(200);
    expect((await entries({ path: "docs" })).statusCode).toBe(200);
  });
});
