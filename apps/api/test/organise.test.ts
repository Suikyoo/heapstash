import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { startHarness, type Harness, type ApiClient } from "./harness.js";

let h: Harness;
let admin: ApiClient;
let rw: ApiClient & { id: string };
let ro: ApiClient & { id: string };
let id: string;
let base: string;
const audit = async (action: string) => (await h.pool.query("SELECT username, path, dest_path, result, detail, connection_name FROM audit_log WHERE action=$1 ORDER BY id", [action])).rows;

beforeAll(async () => {
  h = await startHarness();
  admin = await h.admin();
  rw = await h.user(admin, "organiser");
  ro = await h.user(admin, "lookup");
  id = await h.connection(admin, { name: "org-conn", grants: [[rw, "read-write"], [ro, "read-only"]] });
  base = `/api/connections/${id}`;
});
afterAll(async () => { await h.close(); });

describe("folders and rename", () => {
  test("creates a folder and audits it", async () => {
    const response = await rw.post(`${base}/folders`, { path: "", name: "projects" });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ path: "projects", name: "projects" });
    expect(await h.remote.list(h.folder)).toContain("projects");
    expect((await rw.post(`${base}/folders`, { path: "projects", name: "2026" })).json().path).toBe("projects/2026");
    expect(await audit("mkdir")).toMatchObject([{ username: "organiser", path: "projects", result: "success", connection_name: "org-conn" }, { path: "projects/2026" }]);
  });

  test("rejects invalid names and existing names without touching anything", async () => {
    for (const name of ["", "  ", "a/b", "..", ".", "bad\u0000name", ".heapstash-abc123.part"]) {
      expect([name, (await rw.post(`${base}/folders`, { path: "", name })).json().code]).toEqual([name, "INVALID_NAME"]);
    }
    expect((await rw.post(`${base}/folders`, { path: "", name: "projects" })).json().code).toBe("NAME_CONFLICT");
    expect((await rw.post(`${base}/folders`, { path: "missing", name: "x" })).statusCode).toBe(404);
    expect((await rw.post(`${base}/folders`, { path: "../up", name: "x" })).json().code).toBe("INVALID_PATH");
    expect((await audit("mkdir")).filter(r => r.result === "failed").length).toBeGreaterThanOrEqual(2);
  });

  test("renames files and folders, rejects conflicts without overwriting", async () => {
    await h.remote.write(`${h.folder}/a.txt`, "A");
    await h.remote.write(`${h.folder}/b.txt`, "B");
    const renamed = await rw.post(`${base}/entries/rename`, { path: "a.txt", newName: "c.txt" });
    expect(renamed.json()).toEqual({ path: "c.txt", name: "c.txt" });
    expect(await h.remote.exists(`${h.folder}/a.txt`)).toBe(false);
    expect((await h.remote.read(`${h.folder}/c.txt`)).toString()).toBe("A");
    const conflict = await rw.post(`${base}/entries/rename`, { path: "c.txt", newName: "b.txt" });
    expect([conflict.statusCode, conflict.json().code]).toEqual([409, "NAME_CONFLICT"]);
    expect((await h.remote.read(`${h.folder}/b.txt`)).toString()).toBe("B");
    expect((await h.remote.read(`${h.folder}/c.txt`)).toString()).toBe("A");
    expect((await rw.post(`${base}/entries/rename`, { path: "c.txt", newName: "x/y" })).json().code).toBe("INVALID_NAME");
    expect((await rw.post(`${base}/entries/rename`, { path: "ghost.txt", newName: "y" })).json().code).toBe("ENTRY_NOT_FOUND");
    expect((await rw.post(`${base}/entries/rename`, { path: "projects/2026", newName: "2027" })).json().path).toBe("projects/2027");
    expect((await audit("rename"))[0]).toMatchObject({ path: "a.txt", dest_path: "c.txt", result: "success" });
  });

  test("read-only Users cannot create or rename", async () => {
    expect((await ro.post(`${base}/folders`, { path: "", name: "ro" })).statusCode).toBe(403);
    expect((await ro.post(`${base}/entries/rename`, { path: "b.txt", newName: "z" })).statusCode).toBe(403);
    expect(await h.remote.exists(`${h.folder}/ro`)).toBe(false);
  });
});

describe("move", () => {
  test("moves several selected Entries into a folder", async () => {
    await h.remote.mkdir(`${h.folder}/dest`);
    await h.remote.mkdir(`${h.folder}/srcdir`);
    await h.remote.write(`${h.folder}/srcdir/inner.txt`, "i");
    await h.remote.write(`${h.folder}/m1.txt`, "1");
    await h.remote.write(`${h.folder}/m2.txt`, "2");
    const response = await rw.post(`${base}/entries/move`, { paths: ["m1.txt", "m2.txt", "srcdir"], destination: "dest" });
    expect(response.json()).toEqual({ moved: 3 });
    expect(await h.remote.list(`${h.folder}/dest`)).toEqual(["m1.txt", "m2.txt", "srcdir"]);
    expect(await h.remote.exists(`${h.folder}/dest/srcdir/inner.txt`)).toBe(true);
    const rows = await audit("move");
    expect(rows.map(r => [r.path, r.dest_path, r.result])).toEqual([["m1.txt", "dest/m1.txt", "success"], ["m2.txt", "dest/m2.txt", "success"], ["srcdir", "dest/srcdir", "success"]]);
  });

  test("a conflict rejects the whole move and overwrites nothing", async () => {
    await h.remote.write(`${h.folder}/n1.txt`, "new1");
    await h.remote.write(`${h.folder}/n2.txt`, "new2");
    await h.remote.write(`${h.folder}/dest/n2.txt`, "existing");
    const response = await rw.post(`${base}/entries/move`, { paths: ["n1.txt", "n2.txt"], destination: "dest" });
    expect([response.statusCode, response.json().code]).toEqual([409, "NAME_CONFLICT"]);
    expect(response.json().message).toContain("n2.txt");
    expect(await h.remote.exists(`${h.folder}/n1.txt`)).toBe(true);
    expect((await h.remote.read(`${h.folder}/dest/n2.txt`)).toString()).toBe("existing");
    expect((await h.remote.read(`${h.folder}/n2.txt`)).toString()).toBe("new2");
  });

  test("rejects moving a folder into itself, moving the root, bad destinations and read-only moves", async () => {
    expect((await rw.post(`${base}/entries/move`, { paths: ["dest"], destination: "dest/srcdir" })).json().code).toBe("INVALID_MOVE");
    expect((await rw.post(`${base}/entries/move`, { paths: [""], destination: "dest" })).statusCode).toBe(400);
    expect((await rw.post(`${base}/entries/move`, { paths: ["b.txt"], destination: "nowhere" })).statusCode).toBe(404);
    expect((await rw.post(`${base}/entries/move`, { paths: ["b.txt"], destination: "../.." })).json().code).toBe("INVALID_PATH");
    expect((await rw.post(`${base}/entries/move`, { paths: ["b.txt"], destination: "c.txt" })).json().code).toBe("NOT_A_FOLDER");
    expect((await rw.post(`${base}/entries/move`, { paths: [], destination: "dest" })).statusCode).toBe(400);
    expect((await ro.post(`${base}/entries/move`, { paths: ["b.txt"], destination: "dest" })).statusCode).toBe(403);
  });
});

describe("delete", () => {
  test("reports a descendant count for the confirmation", async () => {
    await h.remote.mkdir(`${h.folder}/tree`); await h.remote.mkdir(`${h.folder}/tree/sub`);
    await h.remote.write(`${h.folder}/tree/a.txt`, "a"); await h.remote.write(`${h.folder}/tree/sub/b.txt`, "b");
    expect((await ro.get(`${base}/entries/info`, { query: { path: "tree" } })).json()).toEqual({ name: "tree", kind: "folder", size: expect.any(Number), descendants: 3 });
    expect((await ro.get(`${base}/entries/info`, { query: { path: "tree/a.txt" } })).json()).toMatchObject({ kind: "file", descendants: 0 });
    expect((await ro.get(`${base}/entries/info`, { query: { path: "" } })).statusCode).toBe(400);
  });

  test("deletes recursively and permanently, links by themselves, and audits each path", async () => {
    await h.remote.symlink("/", `${h.folder}/tree/out-link`);
    await h.remote.write(`${h.folder}/single.txt`, "s");
    const response = await rw.post(`${base}/entries/delete`, { paths: ["tree", "single.txt"] });
    expect(response.json()).toEqual({ deleted: 5 + 1 });
    expect(await h.remote.exists(`${h.folder}/tree`)).toBe(false);
    expect(await h.remote.exists(`${h.folder}/single.txt`)).toBe(false);
    expect(await h.remote.exists("/upload")).toBe(true); // the link target was not touched
    expect((await audit("delete")).map(r => [r.path, r.result])).toEqual([["tree", "success"], ["single.txt", "success"]]);
  });

  test("deletes folders that contain stray partial-upload files", async () => {
    await h.remote.mkdir(`${h.folder}/stray`);
    await h.remote.write(`${h.folder}/stray/.heapstash-0123456789abcdef.part`, "x");
    expect((await rw.post(`${base}/entries/delete`, { paths: ["stray"] })).statusCode).toBe(200);
    expect(await h.remote.exists(`${h.folder}/stray`)).toBe(false);
  });

  test("refuses the root, missing Entries and read-only Users", async () => {
    expect((await rw.post(`${base}/entries/delete`, { paths: [""] })).statusCode).toBe(400);
    expect((await rw.post(`${base}/entries/delete`, { paths: ["ghost"] })).json().code).toBe("ENTRY_NOT_FOUND");
    expect((await ro.post(`${base}/entries/delete`, { paths: ["b.txt"] })).statusCode).toBe(403);
    expect(await h.remote.exists(`${h.folder}/b.txt`)).toBe(true);
  });
});
