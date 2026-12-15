import { afterAll, beforeAll, describe, expect, test } from "vitest";
import http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { unzipSync } from "fflate";
import { startHarness, type Harness, type ApiClient } from "./harness.js";

let h: Harness;
let admin: ApiClient;
let rw: ApiClient & { id: string };
let ro: ApiClient & { id: string };
let id: string;
let base: string;
const OCTET = { "content-type": "application/octet-stream" };
const upload = (client: ApiClient, query: Record<string, string>, data: Buffer | string) =>
  client.request("POST", `${base}/upload`, Buffer.from(data), { query, headers: OCTET });
const remoteList = () => h.remote.list(h.folder);

beforeAll(async () => {
  h = await startHarness({ zipCapBytes: 10_000, uploadMaxBytes: 3_000_000 });
  admin = await h.admin();
  rw = await h.user(admin, "writer");
  ro = await h.user(admin, "viewer");
  id = await h.connection(admin, { grants: [[rw, "read-write"], [ro, "read-only"]] });
  base = `/api/connections/${id}`;
});
afterAll(async () => { await h.close(); });

describe("download", () => {
  test("streams a file with attachment headers", async () => {
    await h.remote.write(`${h.folder}/hello.txt`, "hello world");
    const response = await ro.get(`${base}/download`, { query: { path: "hello.txt" } });
    expect(response.statusCode).toBe(200);
    expect(response.body).toBe("hello world");
    expect(response.headers).toMatchObject({ "content-length": "11", "accept-ranges": "bytes", "x-content-type-options": "nosniff" });
    expect(response.headers["content-disposition"]).toContain('attachment; filename="hello.txt"');
  });

  test("supports HTTP Range requests", async () => {
    await h.remote.write(`${h.folder}/digits.txt`, "0123456789");
    const get = (range: string) => ro.get(`${base}/download`, { query: { path: "digits.txt" }, headers: { range } });
    const middle = await get("bytes=2-5");
    expect([middle.statusCode, middle.body, middle.headers["content-range"]]).toEqual([206, "2345", "bytes 2-5/10"]);
    const open = await get("bytes=7-");
    expect([open.statusCode, open.body]).toEqual([206, "789"]);
    const suffix = await get("bytes=-3");
    expect([suffix.statusCode, suffix.body]).toEqual([206, "789"]);
    const bad = await get("bytes=50-60");
    expect([bad.statusCode, bad.headers["content-range"]]).toEqual([416, "bytes */10"]);
  });

  test("missing Entries, folders and unknown Connections give clear errors; non-ASCII names work", async () => {
    expect((await ro.get(`${base}/download`, { query: { path: "missing.txt" } })).json().code).toBe("ENTRY_NOT_FOUND");
    expect((await ro.get(`${base}/download`, { query: { path: "" } })).statusCode).toBe(400);
    await h.remote.mkdir(`${h.folder}/dir`);
    expect((await ro.get(`${base}/download`, { query: { path: "dir" } })).json().code).toBe("NOT_A_FILE");
    await h.remote.write(`${h.folder}/résumé "v2".txt`, "cv");
    const odd = await ro.get(`${base}/download`, { query: { path: 'résumé "v2".txt' } });
    expect(odd.body).toBe("cv");
    expect(odd.headers["content-disposition"]).toContain("filename*=UTF-8''r%C3%A9sum%C3%A9%20%22v2%22.txt");
  });

  test("an empty file downloads", async () => {
    await h.remote.write(`${h.folder}/empty.txt`, "");
    const response = await ro.get(`${base}/download`, { query: { path: "empty.txt" } });
    expect([response.statusCode, response.body]).toEqual([200, ""]);
  });

  test("requires a Grant on every request", async () => {
    const stranger = await h.user(admin, "stranger");
    expect((await stranger.get(`${base}/download`, { query: { path: "hello.txt" } })).statusCode).toBe(403);
    expect((await h.client().get(`${base}/download`, { query: { path: "hello.txt" } })).statusCode).toBe(401);
  });
});

describe("upload", () => {
  test("publishes the file and reports it in the folder; audit records it", async () => {
    const response = await upload(rw, { name: "up.txt" }, "uploaded bytes");
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ name: "up.txt", path: "up.txt", size: 14 });
    expect((await h.remote.read(`${h.folder}/up.txt`)).toString()).toBe("uploaded bytes");
    expect((await remoteList()).filter(n => n.endsWith(".part"))).toEqual([]);
    const row = (await h.pool.query("SELECT * FROM audit_log WHERE action='upload' AND result='success' AND path='up.txt'")).rows[0];
    expect(row).toMatchObject({ username: "writer", connection_id: id });
  });

  test("uploads into sub-folders and validates names and destinations", async () => {
    await h.remote.mkdir(`${h.folder}/sub`);
    expect((await upload(rw, { path: "sub", name: "in.txt" }, "x")).json().path).toBe("sub/in.txt");
    for (const name of ["", "a/b", "..", ".", "x".repeat(300)]) expect((await upload(rw, { name }, "x")).json().code).toBe("INVALID_NAME");
    expect((await upload(rw, { path: "nope", name: "a.txt" }, "x")).json().code).toBe("ENTRY_NOT_FOUND");
    expect((await upload(rw, { path: "../x", name: "a.txt" }, "x")).json().code).toBe("INVALID_PATH");
    expect((await upload(rw, { name: "a.txt", conflict: "overwrite" }, "x")).statusCode).toBe(400);
  });

  test("conflicts: refuse by default, Replace, or Keep both", async () => {
    await upload(rw, { name: "dup.txt" }, "original");
    const refused = await upload(rw, { name: "dup.txt" }, "second");
    expect([refused.statusCode, refused.json().code]).toEqual([409, "NAME_CONFLICT"]);
    expect((await h.remote.read(`${h.folder}/dup.txt`)).toString()).toBe("original");
    expect((await remoteList()).filter(n => n.endsWith(".part"))).toEqual([]);

    expect((await upload(rw, { name: "dup.txt", conflict: "replace" }, "replaced")).statusCode).toBe(201);
    expect((await h.remote.read(`${h.folder}/dup.txt`)).toString()).toBe("replaced");

    const kept = await upload(rw, { name: "dup.txt", conflict: "keep-both" }, "kept");
    expect(kept.json().name).toBe("dup (1).txt");
    const kept2 = await upload(rw, { name: "dup.txt", conflict: "keep-both" }, "kept2");
    expect(kept2.json().name).toBe("dup (2).txt");
    expect((await h.remote.read(`${h.folder}/dup.txt`)).toString()).toBe("replaced");
    expect((await h.remote.read(`${h.folder}/dup (1).txt`)).toString()).toBe("kept");

    await h.remote.mkdir(`${h.folder}/adir`);
    expect((await upload(rw, { name: "adir", conflict: "replace" }, "x")).json().code).toBe("NAME_CONFLICT");
  });

  test("a read-only User cannot upload", async () => {
    const response = await upload(ro, { name: "nope.txt" }, "x");
    expect(response.statusCode).toBe(403);
    expect(await remoteList()).not.toContain("nope.txt");
  });

  test("files over the limit are refused and leave nothing behind", async () => {
    const declared = await upload(rw, { name: "huge.bin" }, Buffer.alloc(3_000_001));
    expect([declared.statusCode, declared.json().code]).toEqual([413, "UPLOAD_TOO_LARGE"]);
    expect(await remoteList()).not.toContain("huge.bin");
  });

  describe("over a real socket", () => {
    let port: number;
    let cookieHeaders: Record<string, string>;
    beforeAll(async () => {
      await h.app.listen({ port: 0, host: "127.0.0.1" });
      port = (h.app.server.address() as { port: number }).port;
      cookieHeaders = { cookie: rw.cookie, "x-csrf-token": rw.csrf, "content-type": "application/octet-stream" };
    });

    const send = (name: string, body: Buffer, extra: Record<string, string> = {}) => new Promise<{ status: number; body: string }>((resolve, reject) => {
      const request = http.request({ host: "127.0.0.1", port, method: "POST", path: `${base}/upload?name=${encodeURIComponent(name)}`, headers: { ...cookieHeaders, "content-length": String(body.length), ...extra } }, response => {
        let text = ""; response.on("data", c => text += c); response.on("end", () => resolve({ status: response.statusCode!, body: text }));
      });
      request.on("error", reject);
      request.end(body);
    });

    test("streams a multi-megabyte file in and back out byte-for-byte", async () => {
      const data = randomBytes(2_500_000);
      const result = await send("blob.bin", data);
      expect(result.status).toBe(201);
      const stored = await h.remote.read(`${h.folder}/blob.bin`);
      expect(createHash("sha256").update(stored).digest("hex")).toBe(createHash("sha256").update(data).digest("hex"));
      const downloaded = await new Promise<Buffer>((resolve, reject) => {
        http.get({ host: "127.0.0.1", port, path: `${base}/download?path=blob.bin`, headers: { cookie: rw.cookie } }, response => {
          const chunks: Buffer[] = []; response.on("data", c => chunks.push(c)); response.on("end", () => resolve(Buffer.concat(chunks)));
        }).on("error", reject);
      });
      expect(downloaded.equals(data)).toBe(true);
    });

    test("a cancelled upload leaves no partial file and nothing is published", async () => {
      const before = await remoteList();
      await new Promise<void>((resolve) => {
        const request = http.request({ host: "127.0.0.1", port, method: "POST", path: `${base}/upload?name=cancelled.bin`, headers: { ...cookieHeaders, "content-length": "2000000" } });
        request.on("error", () => resolve());
        request.write(randomBytes(300_000), () => setTimeout(() => request.destroy(), 300));
      });
      // The server reacts to the dropped socket asynchronously: wait for its failure record, then inspect the remote.
      let failed: Array<{ detail: string }> = [];
      for (let attempt = 0; attempt < 50 && !failed.length; attempt++) {
        failed = (await h.pool.query("SELECT detail FROM audit_log WHERE action='upload' AND result='failed' AND path='cancelled.bin'")).rows;
        if (!failed.length) await new Promise(r => setTimeout(r, 200));
      }
      expect(failed.map(r => r.detail)).toEqual(["aborted"]);
      const after = await remoteList();
      expect(after.filter(n => n.endsWith(".part") || n === "cancelled.bin")).toEqual([]);
      expect(after).toEqual(before);
    });
  });
});

describe("zip", () => {
  test("streams a folder tree as a zip, skipping links", async () => {
    const z = `${h.folder}/zipme`;
    await h.remote.mkdir(z); await h.remote.mkdir(`${z}/inner`); await h.remote.mkdir(`${z}/emptydir`);
    await h.remote.write(`${z}/a.txt`, "alpha"); await h.remote.write(`${z}/inner/b.txt`, "bravo");
    await h.remote.symlink("a.txt", `${z}/link-to-a`);
    await h.remote.symlink("/", `${z}/link-out`);
    const response = await ro.get(`${base}/zip`, { query: { path: "zipme" } });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toBe("application/zip");
    expect(response.headers["content-disposition"]).toContain("zipme.zip");
    const files = unzipSync(new Uint8Array(response.rawPayload));
    expect(Object.keys(files).sort()).toEqual(["a.txt", "emptydir/", "inner/", "inner/b.txt"]);
    expect(Buffer.from(files["inner/b.txt"]).toString()).toBe("bravo");
  });

  test("oversize requests are refused at the cap with a clear message", async () => {
    await h.remote.mkdir(`${h.folder}/bulk`);
    await h.remote.write(`${h.folder}/bulk/big.bin`, Buffer.alloc(10_001));
    const response = await ro.get(`${base}/zip`, { query: { path: "bulk" } });
    expect([response.statusCode, response.json().code]).toEqual([413, "ZIP_TOO_LARGE"]);
    expect(response.json().message).toMatch(/limit/i);
  });

  test("zip/check reports size and cap without streaming an archive", async () => {
    const ok = await ro.get(`${base}/zip/check`, { query: { path: "zipme" } });
    expect(ok.json()).toEqual({ files: 2, bytes: 10 });
    expect((await ro.get(`${base}/zip/check`, { query: { path: "bulk" } })).json().code).toBe("ZIP_TOO_LARGE");
  });

  test("denied reads are audited", async () => {
    const outsider = await h.user(admin, "denied-reader");
    await outsider.get(`${base}/download`, { query: { path: "hello.txt" } });
    await outsider.get(`${base}/zip`, { query: { path: "zipme" } });
    const rows = (await h.pool.query("SELECT action FROM audit_log WHERE username='denied-reader' AND result='denied' ORDER BY id")).rows.map(r => r.action);
    expect(rows).toEqual(["download", "download.zip"]);
  });

  test("needs a Grant and a real folder", async () => {
    const stranger = await h.user(admin, "zip-stranger");
    expect((await stranger.get(`${base}/zip`, { query: { path: "zipme" } })).statusCode).toBe(403);
    expect((await ro.get(`${base}/zip`, { query: { path: "hello.txt" } })).json().code).toBe("NOT_A_FOLDER");
    expect((await ro.get(`${base}/zip`, { query: { path: "../x" } })).statusCode).toBe(400);
  });
});

describe("preview", () => {
  const preview = (path: string) => ro.get(`${base}/preview`, { query: { path } });
  test("serves small images, PDFs and text with restrictive headers", async () => {
    await h.remote.write(`${h.folder}/pic.png`, Buffer.from("89504e470d0a1a0a", "hex"));
    await h.remote.write(`${h.folder}/doc.pdf`, "%PDF-1.4");
    await h.remote.write(`${h.folder}/notes.md`, "# hi");
    const png = await preview("pic.png");
    expect(png.statusCode).toBe(200);
    expect(png.headers).toMatchObject({ "content-type": "image/png", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin" });
    expect(png.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(png.headers["content-disposition"]).toMatch(/^inline/);
    expect((await preview("doc.pdf")).headers["content-type"]).toBe("application/pdf");
    const text = await preview("notes.md");
    expect([text.headers["content-type"], text.body]).toEqual(["text/plain; charset=utf-8", "# hi"]);
  });

  test("SVG is an image only: sandboxed, never html", async () => {
    await h.remote.write(`${h.folder}/evil.svg`, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const svg = await preview("evil.svg");
    expect(svg.headers["content-type"]).toBe("image/svg+xml");
    expect(svg.headers["content-security-policy"]).toMatch(/sandbox/);
    expect(svg.headers["content-security-policy"]).toMatch(/default-src 'none'/);
    await h.remote.write(`${h.folder}/page.html`, "<script>alert(1)</script>");
    const html = await preview("page.html");
    expect(html.headers["content-type"]).toBe("text/plain; charset=utf-8");
  });

  test("unsupported and oversize files are refused so the UI can offer a download", async () => {
    await h.remote.write(`${h.folder}/data.bin`, "x");
    expect((await preview("data.bin")).json().code).toBe("PREVIEW_UNSUPPORTED");
    await h.remote.write(`${h.folder}/large.txt`, Buffer.alloc(5 * 1024 * 1024 + 1, 97));
    expect((await preview("large.txt")).json().code).toBe("PREVIEW_TOO_LARGE");
    await h.remote.write(`${h.folder}/edge.txt`, Buffer.alloc(5 * 1024 * 1024, 97));
    expect((await preview("edge.txt")).statusCode).toBe(200);
    expect((await preview("missing.png")).statusCode).toBe(404);
  });
});
