import { test as base, expect, request, type APIRequestContext, type Page } from "@playwright/test";
import { randomBytes } from "node:crypto";
import { ADMIN } from "./stack.js";
import { BASE_URL } from "./stack.js";

type Session = { csrfToken: string };

/** Signed-in API client for fixtures. Same HTTP contract the web app uses. */
export class Client {
  constructor(readonly ctx: APIRequestContext, private csrf: string) {}
  static async login(username: string, password: string): Promise<Client | null> {
    const ctx = await request.newContext({ baseURL: BASE_URL });
    const res = await ctx.post("/api/auth/login", { data: { username, password } });
    if (!res.ok()) { await ctx.dispose(); return null; }
    return new Client(ctx, ((await res.json()) as Session).csrfToken);
  }
  post(path: string, data: unknown) { return this.ctx.post(path, { data, headers: { "x-csrf-token": this.csrf } }); }
  dispose() { return this.ctx.dispose(); }
}

async function adminClient(): Promise<Client> {
  const settled = await Client.login(ADMIN.username, ADMIN.password);
  if (settled) return settled;
  const boot = await Client.login(ADMIN.username, ADMIN.bootstrapPassword);
  if (!boot) throw new Error("Cannot sign in as the e2e Admin. Remove the e2e stack volumes and retry.");
  const res = await boot.post("/api/auth/password", { currentPassword: ADMIN.bootstrapPassword, newPassword: ADMIN.password });
  if (!res.ok()) throw new Error(`Admin password change failed: ${res.status()}`);
  await boot.dispose();
  const again = await Client.login(ADMIN.username, ADMIN.password);
  if (!again) throw new Error("Admin sign-in failed after password change");
  return again;
}

export type Account = { username: string; password: string };

export const test = base.extend<{ admin: Client; newUser: (opts?: { settled?: boolean }) => Promise<Account> }>({
  admin: async ({}, use) => { const c = await adminClient(); await use(c); await c.dispose(); },
  /** Creates a disposable User. Default: temporary password, change required. settled: password already changed. */
  newUser: async ({ admin }, use) => {
    await use(async ({ settled = false } = {}) => {
      const username = `u-${randomBytes(5).toString("hex")}`;
      const temp = `temp-${randomBytes(6).toString("hex")}`;
      const res = await admin.post("/api/admin/users", { username, password: temp, isAdmin: false });
      if (!res.ok()) throw new Error(`Create user failed: ${res.status()} ${await res.text()}`);
      if (!settled) return { username, password: temp };
      const c = await Client.login(username, temp);
      const password = `settled-${randomBytes(6).toString("hex")}`;
      const ch = await c!.post("/api/auth/password", { currentPassword: temp, newPassword: password });
      if (!ch.ok()) throw new Error(`Settle user failed: ${ch.status()}`);
      await c!.dispose();
      return { username, password };
    });
  },
});

/** Fills the sign-in form and submits it. The form is the same at the domain root and under a prefix. */
export async function signIn(page: Page, username: string, password: string) {
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

export { expect };
