import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const BASE_URL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:18181";
/** The same stack served under a sub-path, behind a prefix-stripping proxy. The trailing slash matters: tests navigate relative to it. */
export const SUBPATH_BASE_URL = process.env.E2E_SUBPATH_BASE_URL ?? "http://127.0.0.1:18182/heapstash/";
export const PROJECT = "heapstash-e2e";
export const ADMIN = { username: "e2e-admin", bootstrapPassword: "e2e-bootstrap-password", password: "e2e-admin-password-1" };
const tmp = join(here, ".tmp");

/** True when tests target a stack the caller already runs (E2E_BASE_URL set). */
export const external = () => Boolean(process.env.E2E_BASE_URL);

function compose(args: string[], env: NodeJS.ProcessEnv) {
  const files = ["-f", resolve(here, "..", "compose.yaml"), "-f", resolve(here, "compose.e2e.yaml")];
  execFileSync("docker", ["compose", "-p", PROJECT, ...files, ...args], { env, stdio: "inherit" });
}

function stackEnv(): NodeJS.ProcessEnv {
  mkdirSync(tmp, { recursive: true });
  const keyFile = join(tmp, "master_key");
  if (!existsSync(keyFile)) writeFileSync(keyFile, randomBytes(32));
  return {
    ...process.env,
    MASTER_KEY_FILE: keyFile,
    WEB_PORT: "18181",
    SUBPATH_PORT: "18182",
    ADMIN_USERNAME: ADMIN.username,
    ADMIN_BOOTSTRAP_PASSWORD: ADMIN.bootstrapPassword,
    POSTGRES_PASSWORD: "e2e-postgres",
  };
}

/** Starts a disposable stack: own compose project, own volumes, own master key. Never touches the dev stack. */
export function up() {
  compose(["up", "-d", "--build", "--wait"], stackEnv());
}

/** Removes only this project's containers and volumes. */
export function down() {
  compose(["down", "-v", "--remove-orphans"], stackEnv());
  rmSync(tmp, { recursive: true, force: true });
}
