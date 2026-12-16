import { readFileSync } from "node:fs";

export function readMasterKey(path = process.env.MASTER_KEY_FILE ?? "/run/secrets/master_key"): Buffer {
  let key: Buffer;
  try {
    key = readFileSync(path);
  } catch {
    throw new Error(`Master key file is not readable: ${path}`);
  }
  if (key.length !== 32) throw new Error("Master key file must contain exactly 32 raw bytes");
  return key;
}

export type AppConfig = {
  /** Sessions end after this many ms without a request. */
  sessionIdleMs: number;
  /** Failed sign-ins per username (or per IP, x4) allowed inside the window. */
  loginMaxFailures: number;
  loginWindowMs: number;
  cookieSecure: boolean;
  /** Max concurrent SFTP sessions per Connection. */
  sftpSessionCap: number;
  sftpIdleMs: number;
  zipCapBytes: number;
  uploadMaxBytes: number;
  previewMaxBytes: number;
  adminUsername?: string;
  adminBootstrapPassword?: string;
  minPasswordLength: number;
  /** Reverse proxies in front of the API whose X-Forwarded-For is trusted. */
  trustProxyHops: number;
};

const num = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);
  return value !== undefined && value !== "" && Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return {
    sessionIdleMs: num(env.SESSION_IDLE_MINUTES, 30) * 60_000,
    loginMaxFailures: num(env.LOGIN_MAX_FAILURES, 5),
    loginWindowMs: num(env.LOGIN_WINDOW_MINUTES, 15) * 60_000,
    cookieSecure: env.COOKIE_SECURE === "true",
    sftpSessionCap: num(env.SFTP_SESSION_CAP, 5),
    sftpIdleMs: num(env.SFTP_IDLE_SECONDS, 60) * 1000,
    zipCapBytes: num(env.ZIP_CAP_BYTES, 5 * 1024 ** 3),
    uploadMaxBytes: num(env.UPLOAD_MAX_BYTES, 2 * 1024 ** 3),
    previewMaxBytes: 5 * 1024 * 1024,
    adminUsername: env.ADMIN_USERNAME || undefined,
    adminBootstrapPassword: env.ADMIN_BOOTSTRAP_PASSWORD || undefined,
    minPasswordLength: Math.floor(num(env.MIN_PASSWORD_LENGTH, 12)),
    trustProxyHops: Number.isInteger(Number(env.TRUST_PROXY_HOPS)) && env.TRUST_PROXY_HOPS ? Number(env.TRUST_PROXY_HOPS) : 1,
  };
}
