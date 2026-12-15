import { Pool } from "pg";
import { readMasterKey, loadConfig } from "./config.js";
import { ensureFirstAdmin } from "./auth.js";
import { migrate } from "./db/migrate.js";
import { buildApp } from "./app.js";

async function main() {
  const config = loadConfig();
  const masterKey = readMasterKey();
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  pool.on("error", error => console.error("postgres pool error", error));
  await migrate(pool);
  await ensureFirstAdmin(pool, config);
  const app = await buildApp({ pool, masterKey, config });
  const purge = setInterval(() => {
    pool.query("DELETE FROM sessions WHERE last_seen_at < now() - ($1::bigint * interval '1 millisecond')", [config.sessionIdleMs]).catch(error => console.error("session purge failed", error));
  }, 10 * 60_000);
  purge.unref();
  await app.listen({ host: "0.0.0.0", port: Number(process.env.PORT ?? 3000) });
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
