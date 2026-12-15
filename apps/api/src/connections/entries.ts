import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Pool } from "pg";
import { z } from "zod";
import { requireGrant } from "../access.js";
import { audit, actor } from "../audit.js";
import { AppError, badRequest, conflict } from "../errors.js";
import { validateName, validateRelative, withRemote, type EntryInfo, type SessionPool, type StoredConnection } from "./remote.js";

const join = (parent: string, name: string) => (parent ? `${parent}/${name}` : name);
const parentOf = (rel: string) => rel.split("/").slice(0, -1).join("/");
const nameOf = (rel: string) => rel.split("/").at(-1)!;
const pathList = z.array(z.string().min(1)).min(1).max(1000);

export function registerEntryRoutes(app: FastifyInstance, pool: Pool, sessions: SessionPool): void {
  /** Runs a write/read action and records its outcome in the audit log. */
  async function audited<T>(request: FastifyRequest, conn: StoredConnection, action: string, path: string | undefined, destPath: string | undefined, run: () => Promise<T>): Promise<T> {
    try {
      const result = await run();
      await audit(pool, { ...actor(request), connectionId: conn.id, connectionName: conn.name, action, path, destPath, result: "success" });
      return result;
    } catch (error) {
      await audit(pool, { ...actor(request), connectionId: conn.id, connectionName: conn.name, action, path, destPath, result: "failed", detail: error instanceof AppError ? error.code : String(error) });
      throw error;
    }
  }

  app.get<{ Params: { connectionId: string }; Querystring: { path?: string; sort?: string; order?: string; offset?: string; limit?: string } }>("/api/connections/:connectionId/entries", async (request) => {
    const { conn } = await requireGrant(pool, request, request.params.connectionId, "read");
    const query = z.object({
      path: z.string().default(""), sort: z.enum(["name", "size", "modified"]).default("name"), order: z.enum(["asc", "desc"]).default("asc"),
      offset: z.coerce.number().int().min(0).default(0), limit: z.coerce.number().int().min(1).max(500).default(100),
    }).safeParse(request.query);
    if (!query.success) throw badRequest(query.error.issues[0].message, "INVALID_QUERY");
    const { path, sort, order, offset, limit } = query.data;
    const all = await withRemote(sessions, conn, async remote => remote.list((await remote.resolveFolder(path)).full));
    const dir = order === "desc" ? -1 : 1;
    const key: Record<string, (a: EntryInfo, b: EntryInfo) => number> = {
      name: (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }),
      size: (a, b) => a.size - b.size || a.name.localeCompare(b.name),
      modified: (a, b) => (a.modifiedAt ?? "").localeCompare(b.modifiedAt ?? "") || a.name.localeCompare(b.name),
    };
    all.sort((a, b) => (Number(b.kind === "folder") - Number(a.kind === "folder")) || dir * key[sort](a, b));
    return { path, total: all.length, offset, limit, entries: all.slice(offset, offset + limit) };
  });

  app.get<{ Params: { connectionId: string }; Querystring: { path?: string } }>("/api/connections/:connectionId/entries/info", async (request) => {
    const { conn } = await requireGrant(pool, request, request.params.connectionId, "read");
    const path = request.query.path ?? "";
    if (!validateRelative(path).length) throw badRequest("Choose an Entry inside the root", "INVALID_PATH");
    return withRemote(sessions, conn, async remote => {
      const { full, attrs } = await remote.resolveExisting(path);
      const kind = attrs.isSymbolicLink() ? "link" : attrs.isDirectory() ? "folder" : "file";
      return { name: nameOf(path), kind, size: attrs.size, descendants: kind === "folder" ? await remote.countDescendants(full) : 0 };
    });
  });

  app.post<{ Params: { connectionId: string } }>("/api/connections/:connectionId/folders", async (request, reply) => {
    const { conn } = await requireGrant(pool, request, request.params.connectionId, "write", "mkdir");
    const body = z.object({ path: z.string().default(""), name: z.unknown() }).safeParse(request.body);
    if (!body.success) throw badRequest("path and name are required", "INVALID_REQUEST");
    const name = validateName(body.data.name);
    const target = join(body.data.path, name);
    await audited(request, conn, "mkdir", target, undefined, () => withRemote(sessions, conn, async remote => {
      const parent = await remote.resolveFolder(body.data.path);
      const dest = await remote.resolve(target);
      if (dest.attrs) throw conflict(`"${name}" already exists`, "NAME_CONFLICT");
      await remote.mkdir(`${parent.full === "/" ? "" : parent.full}/${name}`);
    }));
    return reply.code(201).send({ path: target, name });
  });

  app.post<{ Params: { connectionId: string } }>("/api/connections/:connectionId/entries/rename", async (request) => {
    const { conn } = await requireGrant(pool, request, request.params.connectionId, "write", "rename");
    const body = z.object({ path: z.string().min(1), newName: z.unknown() }).safeParse(request.body);
    if (!body.success) throw badRequest("path and newName are required", "INVALID_REQUEST");
    const newName = validateName(body.data.newName);
    validateRelative(body.data.path);
    const destRel = join(parentOf(body.data.path), newName);
    await audited(request, conn, "rename", body.data.path, destRel, () => withRemote(sessions, conn, async remote => {
      const source = await remote.resolveExisting(body.data.path);
      const dest = await remote.resolve(destRel);
      if (dest.attrs) throw conflict(`"${newName}" already exists`, "NAME_CONFLICT");
      await remote.rename(source.full, dest.full);
    }));
    return { path: destRel, name: newName };
  });

  app.post<{ Params: { connectionId: string } }>("/api/connections/:connectionId/entries/move", async (request) => {
    const { conn } = await requireGrant(pool, request, request.params.connectionId, "write", "move");
    const body = z.object({ paths: pathList, destination: z.string().default("") }).safeParse(request.body);
    if (!body.success) throw badRequest("paths and destination are required", "INVALID_REQUEST");
    const { paths, destination } = body.data;
    for (const path of paths) if (!validateRelative(path).length) throw badRequest("Cannot move the root", "INVALID_PATH");
    const moves = paths.map(path => ({ path, dest: join(destination, nameOf(path)) }));
    return withRemote(sessions, conn, async remote => {
      const destFolder = await remote.resolveFolder(destination);
      // Validate everything first so a conflict leaves nothing half-moved.
      const plan: Array<{ path: string; dest: string; from: string; to: string }> = [];
      const conflicts: string[] = [];
      for (const move of moves) {
        const source = await remote.resolveExisting(move.path);
        if (move.dest === move.path) { conflicts.push(nameOf(move.path)); continue; }
        if (source.attrs.isDirectory() && !source.attrs.isSymbolicLink() && (destination === move.path || destination.startsWith(`${move.path}/`))) throw badRequest("Cannot move a folder into itself", "INVALID_MOVE");
        if ((await remote.lstat(`${destFolder.full === "/" ? "" : destFolder.full}/${nameOf(move.path)}`))) conflicts.push(nameOf(move.path));
        plan.push({ ...move, from: source.full, to: `${destFolder.full === "/" ? "" : destFolder.full}/${nameOf(move.path)}` });
      }
      if (new Set(plan.map(p => p.dest)).size !== plan.length) conflicts.push("(duplicate names in selection)");
      if (conflicts.length) {
        for (const move of moves) await audit(pool, { ...actor(request), connectionId: conn.id, connectionName: conn.name, action: "move", path: move.path, destPath: move.dest, result: "failed", detail: "NAME_CONFLICT" });
        throw conflict(`Already exists in the destination: ${[...new Set(conflicts)].join(", ")}`, "NAME_CONFLICT", { names: conflicts });
      }
      for (const step of plan) {
        try {
          await remote.rename(step.from, step.to);
          await audit(pool, { ...actor(request), connectionId: conn.id, connectionName: conn.name, action: "move", path: step.path, destPath: step.dest, result: "success" });
        } catch (error) {
          await audit(pool, { ...actor(request), connectionId: conn.id, connectionName: conn.name, action: "move", path: step.path, destPath: step.dest, result: "failed", detail: error instanceof AppError ? error.code : String(error) });
          throw error;
        }
      }
      return { moved: plan.length };
    });
  });

  app.post<{ Params: { connectionId: string } }>("/api/connections/:connectionId/entries/delete", async (request) => {
    const { conn } = await requireGrant(pool, request, request.params.connectionId, "write", "delete");
    const body = z.object({ paths: pathList }).safeParse(request.body);
    if (!body.success) throw badRequest("paths are required", "INVALID_REQUEST");
    for (const path of body.data.paths) if (!validateRelative(path).length) throw badRequest("Cannot delete the root", "INVALID_PATH");
    let deleted = 0;
    for (const path of body.data.paths) {
      try { deleted += await audited(request, conn, "delete", path, undefined, () => withRemote(sessions, conn, async remote => {
        const { full, attrs } = await remote.resolveExisting(path);
        const count = 1 + (attrs.isDirectory() && !attrs.isSymbolicLink() ? await remote.countDescendants(full) : 0);
        await remote.removeTree(full);
        return count;
      })); } catch (error) {
        if (error instanceof AppError && deleted) throw new AppError(error.statusCode, error.code, `${error.message} (${deleted} Entries were already deleted)`, { ...error.extra, deleted });
        throw error;
      }
    }
    return { deleted };
  });
}

