export class ApiError extends Error {
  status: number;
  code: string;
  extra: Record<string, unknown>;
  constructor(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export type SessionUser = { id: string; username: string; isAdmin: boolean; mustChangePassword: boolean };
export type Session = { user: SessionUser; csrfToken: string; minPasswordLength: number };
export type Level = "read-only" | "read-write";
export type Connection = {
  id: string; name: string; host: string; port: number; username: string; rootPath: string;
  hostKeyFingerprint: string | null; level: Level;
};
export type AdminConnection = Omit<Connection, "level"> & { createdAt: string };
export type EntryKind = "file" | "folder" | "link";
export type Entry = { name: string; kind: EntryKind; size: number | null; modifiedAt: string | null };
export type Listing = { path: string; total: number; offset: number; limit: number; entries: Entry[] };
export type ManagedUser = {
  id: string; username: string; isAdmin: boolean; disabledAt: string | null; mustChangePassword: boolean; createdAt: string;
};
export type AuditEntry = {
  id: string | number; createdAt: string; username: string | null; connectionName: string | null; action: string;
  path: string | null; destPath: string | null; result: "success" | "failed" | "denied"; detail: string | null; ip: string | null;
};
export type TestResult = {
  connected: boolean; fingerprint?: string; hostKeyStatus: "unknown" | "unconfirmed" | "trusted" | "changed";
  pinnedFingerprint?: string | null; code?: string; message?: string;
};

/**
 * Resolves an app-relative path against the base path the app was built with, so the
 * same code works at the domain root and under a proxy prefix. Vite inlines BASE_URL
 * at build time and guarantees the trailing slash.
 *
 * Apply it exactly once, at the point a path becomes a request: api() already does it,
 * so pass api() a bare "/api/..." path. Wrap by hand only when handing a URL straight
 * to the browser (fetch, XMLHttpRequest, an anchor href, an img or iframe src).
 * Both mistakes are invisible at the domain root, where this is the identity function;
 * only the sub-path e2e project catches them.
 */
export const apiUrl = (path: string) => import.meta.env.BASE_URL + path.replace(/^\//, "");

let csrfToken = "";
let unauthorizedHandler: (() => void) | null = null;

export function setCsrfToken(token: string) { csrfToken = token; }
export function getCsrfToken() { return csrfToken; }
export function setUnauthorizedHandler(fn: (() => void) | null) { unauthorizedHandler = fn; }
export function notifyUnauthorized() { unauthorizedHandler?.(); }

type Options = { signal?: AbortSignal; keepOn401?: boolean };

export async function api<T = void>(method: string, path: string, body?: unknown, opts: Options = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method !== "GET") headers["x-csrf-token"] = csrfToken;
  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      method, headers, credentials: "same-origin", signal: opts.signal,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new ApiError(0, "NETWORK", "Cannot reach the server. Check your connection and try again.");
  }
  if (res.ok) {
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }
  throw await toApiError(res, opts.keepOn401);
}

export async function toApiError(res: Response, keepOn401 = false): Promise<ApiError> {
  let data: Record<string, unknown> = {};
  try { data = await res.json(); } catch { /* not JSON */ }
  const { code, message, ...extra } = data;
  if (res.status === 401 && !keepOn401) unauthorizedHandler?.();
  return new ApiError(
    res.status,
    typeof code === "string" ? code : "ERROR",
    typeof message === "string" ? message : `Request failed (${res.status})`,
    extra,
  );
}

export function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : "Something went wrong.";
}

export const q = (params: Record<string, string | number | undefined | null>) => {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : "";
};

export const connUrl = (id: string, suffix = "") => `/api/connections/${encodeURIComponent(id)}${suffix}`;
export const joinPath = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
export const parentPath = (p: string) => p.split("/").slice(0, -1).join("/");
