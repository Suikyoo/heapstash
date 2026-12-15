import type { FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { requireGrant } from "../access.js";
import { audit, actor } from "../audit.js";
import { AppError, badRequest, conflict } from "../errors.js";
import type { AppConfig } from "../config.js";
import { validateName, type RemoteSession, type SessionPool } from "./remote.js";

const join = (parent: string, name: string) => (parent ? `${parent}/${name}` : name);

function keepBothName(name: string, attempt: number): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (${attempt})${name.slice(dot)}` : `${name} (${attempt})`;
}

export function registerUploadRoutes(app: FastifyInstance, pool: Pool, sessions: SessionPool, config: AppConfig): void {
  // File bodies are streamed straight through; never parsed or buffered.
  app.addContentTypeParser("*", (_request, payload, done) => done(null, payload));

  app.post<{ Params: { connectionId: string }; Querystring: { path?: string; name?: string; conflict?: string } }>("/api/connections/:connectionId/upload", async (request, reply) => {
    const { conn } = await requireGrant(pool, request, request.params.connectionId, "write", "upload");
    const query = z.object({ path: z.string().default(""), name: z.unknown(), conflict: z.enum(["fail", "replace", "keep-both"]).default("fail") }).safeParse(request.query);
    if (!query.success) throw badRequest("conflict must be fail, replace or keep-both", "INVALID_QUERY");
    const name = validateName(query.data.name);
    const mode = query.data.conflict;
    const declared = Number(request.headers["content-length"]);
    const targetRel = join(query.data.path, name);
    const log = (result: "success" | "failed", detail?: string, path = targetRel) =>
      audit(pool, { ...actor(request), connectionId: conn.id, connectionName: conn.name, action: "upload", path, result, detail });
    if (Number.isFinite(declared) && declared > config.uploadMaxBytes) { await log("failed", "UPLOAD_TOO_LARGE"); throw new AppError(413, "UPLOAD_TOO_LARGE", "File is larger than the upload limit"); }
    const body = request.body as NodeJS.ReadableStream | undefined;
    if (!body || typeof (body as any).pipe !== "function") throw badRequest("Send the file as the raw request body", "INVALID_UPLOAD");

    const remote: RemoteSession = await sessions.acquire(conn);
    let broken = false;
    let temp: string | undefined;
    try {
      const folder = await remote.resolveFolder(query.data.path);
      const target = (await remote.resolve(targetRel));
      if (target.attrs && mode === "fail") throw conflict(`"${name}" already exists`, "NAME_CONFLICT");
      if (target.attrs && (target.attrs.isDirectory() && !target.attrs.isSymbolicLink())) throw conflict(`"${name}" is a folder and cannot be replaced`, "NAME_CONFLICT");
      temp = `${folder.full === "/" ? "" : folder.full}/.heapstash-${randomBytes(8).toString("hex")}.part`;
      let received = 0;
      const limiter = new Transform({ transform(chunk, _enc, cb) {
        received += chunk.length;
        cb(received > config.uploadMaxBytes ? new AppError(413, "UPLOAD_TOO_LARGE", "File is larger than the upload limit") : null, chunk);
      } });
      await pipeline(body as NodeJS.ReadableStream, limiter, remote.writeStream(temp));

      const dir = folder.full === "/" ? "" : folder.full;
      let finalName = name;
      if (mode === "keep-both") {
        for (let attempt = 1; await remote.lstat(`${dir}/${finalName}`); attempt++) {
          if (attempt > 200) throw conflict("Could not find a free name", "NAME_CONFLICT");
          finalName = keepBothName(name, attempt);
        }
        await remote.rename(temp, `${dir}/${finalName}`);
      } else if (mode === "replace" && target.attrs) {
        const posixRename = () => new Promise<void>((resolve, reject) => {
          try { (remote.sftp as any).ext_openssh_rename(temp, target.full, (error: unknown) => (error ? reject(error) : resolve())); } catch (error) { reject(error); }
        });
        try { await posixRename(); }
        catch {
          // No atomic overwrite available: park the original, publish, then drop the original; restore it if publishing fails.
          const backup = `${dir}/.heapstash-${randomBytes(8).toString("hex")}.part`;
          await remote.rename(target.full, backup);
          try { await remote.rename(temp, target.full); }
          catch (error) { await remote.rename(backup, target.full).catch(() => undefined); throw error; }
          await remote.unlink(backup).catch(() => undefined);
        }
      } else {
        try { await remote.rename(temp, `${dir}/${finalName}`); }
        catch (error) {
          if (await remote.lstat(`${dir}/${finalName}`).catch(() => null)) throw conflict(`"${name}" already exists`, "NAME_CONFLICT");
          throw error;
        }
      }
      temp = undefined;
      const finalRel = join(query.data.path, finalName);
      await log("success", undefined, finalRel);
      return reply.code(201).send({ name: finalName, path: finalRel, size: received });
    } catch (error) {
      broken = !(error instanceof AppError) || error.statusCode === 502;
      if (temp) {
        const leftover = temp;
        await remote.unlink(leftover).catch(async () => {
          // The session may be dead (client abort, network); try once on a fresh session.
          await sessions.acquire(conn).then(async fresh => { await fresh.unlink(leftover).catch(() => undefined); fresh.release(); }).catch(() => undefined);
        });
      }
      const clientGone = request.raw.aborted || ((error as { code?: string }).code ?? "") === "ERR_STREAM_PREMATURE_CLOSE" || (error as Error)?.message === "aborted";
      const detail = clientGone ? "aborted" : error instanceof AppError ? error.code : error instanceof Error ? error.message : String(error);
      await log("failed", detail);
      if (error instanceof AppError) { body.resume?.(); throw error; }
      throw new AppError(clientGone ? 499 : 502, clientGone ? "UPLOAD_ABORTED" : "UPLOAD_FAILED", "The upload did not complete and was discarded");
    } finally {
      remote.release(broken);
    }
  });
}
