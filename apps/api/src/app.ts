import Fastify from "fastify";
import cookie from "@fastify/cookie";
import type { Pool } from "pg";
import { AppError } from "./errors.js";
import { registerAuth } from "./auth.js";
import { registerUserRoutes } from "./users.js";
import { registerAuditRoutes } from "./auditRoutes.js";
import { registerConnectionRoutes } from "./connections/routes.js";
import { registerEntryRoutes } from "./connections/entries.js";
import { registerDownloadRoutes } from "./connections/download.js";
import { registerUploadRoutes } from "./connections/upload.js";
import { SessionPool } from "./connections/remote.js";
import type { AppConfig } from "./config.js";

export type AppDeps = { pool: Pool; masterKey: Buffer; config: AppConfig; logger?: boolean };

export async function buildApp({ pool, masterKey, config, logger = true }: AppDeps) {
  const app = Fastify({ logger, trustProxy: config.trustProxyHops as unknown as boolean, bodyLimit: 1024 * 1024 });
  const sessions = new SessionPool(config, masterKey);
  app.addHook("onClose", async () => sessions.closeAll());

  app.setErrorHandler((error: any, request, reply) => {
    if (error instanceof AppError) {
      return reply.code(error.statusCode).send({ ...error.extra, code: error.code, message: error.message });
    }
    if (error.statusCode && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ code: error.code ?? "BAD_REQUEST", message: error.message });
    }
    request.log.error(error);
    return reply.code(500).send({ code: "INTERNAL_ERROR", message: "Something went wrong" });
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ code: "NOT_FOUND", message: "Not found" }));
  app.addHook("onSend", async (_request, reply) => { reply.header("X-Content-Type-Options", "nosniff"); });

  const health = async () => {
    await pool.query("SELECT 1");
    return { status: "ok" };
  };
  app.get("/health", health);
  app.get("/api/health", health);

  await app.register(cookie);
  registerAuth(app, pool, config);
  registerUserRoutes(app, pool, config);
  registerConnectionRoutes(app, { pool, masterKey, sessions });
  registerEntryRoutes(app, pool, sessions);
  registerDownloadRoutes(app, { pool, sessions, config });
  registerUploadRoutes(app, pool, sessions, config);
  registerAuditRoutes(app, pool);
  return app;
}
