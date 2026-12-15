import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { ZipArchive } from "archiver";
import { PassThrough, type Readable } from "node:stream";
import { requireGrant } from "../access.js";
import { audit, actor } from "../audit.js";
import { AppError, badRequest } from "../errors.js";
import type { AppConfig } from "../config.js";
import { withRemote, type RemoteSession, type SessionPool, type StoredConnection } from "./remote.js";

export function contentDisposition(kind: "attachment" | "inline", filename: string): string {
  const fallback = filename.replace(/[^\x20-\x7e]|["\\%;]/g, "_");
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

export function parseRange(header: string | undefined, size: number): { start: number; end: number } | "unsatisfiable" | null {
  if (!header) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (match[1] === "" && match[2] === "")) return null; // malformed or multi-range: serve whole file
  let start: number, end: number;
  if (match[1] === "") { const suffix = Number(match[2]); if (suffix === 0) return "unsatisfiable"; start = Math.max(0, size - suffix); end = size - 1; }
  else { start = Number(match[1]); end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1); }
  if (start >= size || start > end) return "unsatisfiable";
  return { start, end };
}

const PREVIEW_TYPES: Record<string, { type: string; sandbox: boolean }> = {
  png: { type: "image/png", sandbox: true }, jpg: { type: "image/jpeg", sandbox: true }, jpeg: { type: "image/jpeg", sandbox: true },
  gif: { type: "image/gif", sandbox: true }, webp: { type: "image/webp", sandbox: true }, svg: { type: "image/svg+xml", sandbox: true },
  pdf: { type: "application/pdf", sandbox: false },
};
const TEXT_EXTENSIONS = new Set(["txt", "md", "markdown", "json", "yaml", "yml", "toml", "ini", "cfg", "conf", "log", "csv", "tsv", "xml", "html", "htm", "css", "scss", "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rb", "go", "rs", "java", "c", "h", "cpp", "hpp", "cs", "php", "sh", "bash", "zsh", "sql", "env", "gitignore", "dockerfile"]);

export function previewTypeFor(name: string): { type: string; sandbox: boolean } | null {
  const ext = name.includes(".") ? name.split(".").at(-1)!.toLowerCase() : name.toLowerCase();
  if (PREVIEW_TYPES[ext]) return PREVIEW_TYPES[ext];
  return TEXT_EXTENSIONS.has(ext) ? { type: "text/plain; charset=utf-8", sandbox: true } : null;
}

type Deps = { pool: Pool; sessions: SessionPool; config: AppConfig };

export function registerDownloadRoutes(app: FastifyInstance, { pool, sessions, config }: Deps): void {
  /** Hands a remote stream to the client; the leased SFTP session is held until the stream ends. */
  function pipeToClient(request: FastifyRequest, reply: FastifyReply, conn: StoredConnection, remote: RemoteSession, action: string, path: string, source: Readable): FastifyReply {
    let done = false;
    const finish = (ok: boolean, detail?: string) => {
      if (done) return;
      done = true;
      source.destroy();
      remote.release(!ok);
      void audit(pool, { ...actor(request), connectionId: conn.id, connectionName: conn.name, action, path, result: ok ? "success" : "failed", detail });
    };
    source.once("end", () => finish(true));
    source.once("error", error => finish(false, error.message));
    reply.raw.once("close", () => { if (!reply.raw.writableFinished) finish(false, "aborted"); else finish(true); });
    return reply.send(source);
  }

  /** Total file bytes under a folder; throws 413 over the cap. Links are skipped. */
  async function measureZip(remote: RemoteSession, full: string): Promise<{ files: number; bytes: number }> {
    let bytes = 0, files = 0;
    for await (const entry of remote.walk(full)) {
      if (entry.kind !== "file") continue;
      files++; bytes += entry.size;
      if (bytes > config.zipCapBytes) throw new AppError(413, "ZIP_TOO_LARGE", `This folder is larger than the ${Math.round(config.zipCapBytes / 1024 ** 2)} MB zip limit. Download smaller parts instead.`);
    }
    return { files, bytes };
  }

  app.get<{ Params: { connectionId: string }; Querystring: { path?: string } }>("/api/connections/:connectionId/zip/check", async (request) => {
    const { conn } = await requireGrant(pool, request, request.params.connectionId, "read");
    return withRemote(sessions, conn, async remote => measureZip(remote, (await remote.resolveFolder(request.query.path ?? "")).full));
  });

  async function lease(conn: StoredConnection) { return sessions.acquire(conn); }

  app.get<{ Params: { connectionId: string }; Querystring: { path?: string } }>("/api/connections/:connectionId/download", async (request, reply) => {
    const { conn } = await requireGrant(pool, request, request.params.connectionId, "read", "download");
    const path = request.query.path ?? "";
    const remote = await lease(conn);
    try {
      const { full, rel, attrs } = await remote.resolveFile(path);
      if (!rel.length) throw badRequest("Choose a file to download", "NOT_A_FILE");
      const range = parseRange(request.headers.range, attrs.size);
      reply.header("Accept-Ranges", "bytes").header("Content-Type", "application/octet-stream").header("X-Content-Type-Options", "nosniff")
        .header("Content-Disposition", contentDisposition("attachment", rel.at(-1)!)).header("Cache-Control", "private, no-store");
      if (range === "unsatisfiable") { reply.header("Content-Range", `bytes */${attrs.size}`); remote.release(); throw new AppError(416, "RANGE_NOT_SATISFIABLE", "Requested range not satisfiable"); }
      if (range) {
        reply.code(206).header("Content-Range", `bytes ${range.start}-${range.end}/${attrs.size}`).header("Content-Length", range.end - range.start + 1);
        return pipeToClient(request, reply, conn, remote, "download", path, remote.readStream(full, range));
      }
      reply.header("Content-Length", attrs.size);
      if (attrs.size === 0) { remote.release(); void audit(pool, { ...actor(request), connectionId: conn.id, connectionName: conn.name, action: "download", path, result: "success" }); return reply.send(Buffer.alloc(0)); }
      return pipeToClient(request, reply, conn, remote, "download", path, remote.readStream(full));
    } catch (error) {
      remote.release(error instanceof AppError && error.statusCode === 502);
      await audit(pool, { ...actor(request), connectionId: conn.id, connectionName: conn.name, action: "download", path, result: "failed", detail: error instanceof AppError ? error.code : String(error) });
      throw error;
    }
  });

  app.get<{ Params: { connectionId: string }; Querystring: { path?: string } }>("/api/connections/:connectionId/preview", async (request, reply) => {
    const { conn } = await requireGrant(pool, request, request.params.connectionId, "read", "preview");
    const path = request.query.path ?? "";
    const remote = await lease(conn);
    try {
      const { full, rel, attrs } = await remote.resolveFile(path);
      if (!rel.length) throw badRequest("Choose a file to preview", "NOT_A_FILE");
      const kind = previewTypeFor(rel.at(-1)!);
      if (!kind) throw new AppError(415, "PREVIEW_UNSUPPORTED", "This file type cannot be previewed. Download it instead.");
      if (attrs.size > config.previewMaxBytes) throw new AppError(413, "PREVIEW_TOO_LARGE", "This file is too large to preview. Download it instead.");
      reply.header("Content-Type", kind.type).header("Content-Length", attrs.size).header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", `default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:${kind.sandbox ? "; sandbox" : ""}`)
        .header("Cross-Origin-Resource-Policy", "same-origin").header("Cache-Control", "private, no-store")
        .header("Content-Disposition", contentDisposition("inline", rel.at(-1)!));
      if (attrs.size === 0) { remote.release(); return reply.send(Buffer.alloc(0)); }
      return pipeToClient(request, reply, conn, remote, "preview", path, remote.readStream(full));
    } catch (error) {
      remote.release(error instanceof AppError && error.statusCode === 502);
      throw error;
    }
  });

  app.get<{ Params: { connectionId: string }; Querystring: { path?: string } }>("/api/connections/:connectionId/zip", async (request, reply) => {
    const { conn } = await requireGrant(pool, request, request.params.connectionId, "read", "download.zip");
    const path = request.query.path ?? "";
    const remote = await lease(conn);
    let started = false;
    try {
      const { full, rel } = await remote.resolveFolder(path);
      await measureZip(remote, full);
      const archive = new ZipArchive({ zlib: { level: 1 } });
      const out = new PassThrough();
      archive.pipe(out);
      started = true;
      let finished = false;
      let currentSource: Readable | undefined;
      const end = (ok: boolean, detail?: string) => {
        if (finished) return;
        finished = true;
        currentSource?.destroy();
        archive.abort();
        out.destroy();
        remote.release(!ok);
        void audit(pool, { ...actor(request), connectionId: conn.id, connectionName: conn.name, action: "download.zip", path, result: ok ? "success" : "failed", detail });
      };
      archive.on("error", (error: Error) => end(false, error.message));
      out.once("end", () => end(true));
      reply.raw.once("close", () => { if (!finished) end(reply.raw.writableFinished, reply.raw.writableFinished ? undefined : "aborted"); });
      void (async () => {
        try {
          for await (const entry of remote.walk(full)) {
            if (finished) return;
            if (entry.kind === "link") continue;
            const date = new Date(entry.mtime * 1000 || Date.now());
            if (entry.kind === "folder") { archive.append(Buffer.alloc(0), { name: `${entry.path}/`, date }); continue; }
            const source = currentSource = remote.readStream(entry.full);
            await new Promise<void>((resolve, reject) => {
              source.once("error", reject);
              archive.once("error", reject);
              source.once("close", () => { if (finished) resolve(); });
              archive.once("entry", () => resolve());
              archive.append(source, { name: entry.path, date });
            });
          }
          if (!finished) await archive.finalize();
        } catch (error) { end(false, error instanceof Error ? error.message : String(error)); }
      })();
      const base = (rel.at(-1) ?? conn.name).replace(/[\r\n]/g, "");
      return reply.header("Content-Type", "application/zip").header("X-Content-Type-Options", "nosniff").header("Cache-Control", "private, no-store")
        .header("Content-Disposition", contentDisposition("attachment", `${base}.zip`)).send(out);
    } catch (error) {
      if (!started) remote.release(error instanceof AppError && error.statusCode === 502);
      await audit(pool, { ...actor(request), connectionId: conn.id, connectionName: conn.name, action: "download.zip", path, result: "failed", detail: error instanceof AppError ? error.code : String(error) });
      throw error;
    }
  });
}
