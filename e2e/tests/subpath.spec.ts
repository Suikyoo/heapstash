import { test, expect } from "../fixtures.js";
import type { Page } from "@playwright/test";

// This project's baseURL is the sub-path itself (".../heapstash/"), so navigations
// are relative to it: "./" is the app root as the LAN hub serves it.

async function signIn(page: Page, username: string, password: string) {
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test.describe("sub-path deployment", () => {
  test("a User signs in behind a prefix-stripping proxy with nothing failing to load", async ({ page, newUser }) => {
    const user = await newUser({ settled: true });
    // A 404 means a URL the app emitted did not survive the prefix; a 5xx means the
    // request reached the API but broke. A 401 does not count: that is how the app
    // discovers nobody is signed in yet.
    const unrouted: string[] = [];
    page.on("response", (r) => {
      if (r.status() === 404 || r.status() >= 500) unrouted.push(`${r.status()} ${new URL(r.url()).pathname}`);
    });

    await page.goto("./");
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await signIn(page, user.username, user.password);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();

    expect(unrouted).toEqual([]);
  });

  test("emits every asset under the configured base path", async ({ page }) => {
    const assets: string[] = [];
    page.on("request", (r) => {
      if (["script", "stylesheet", "font", "image"].includes(r.resourceType())) assets.push(new URL(r.url()).pathname);
    });

    await page.goto("./");
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    expect(assets.length).toBeGreaterThan(0);
    expect(assets.filter((p) => !p.startsWith("/heapstash/"))).toEqual([]);
  });

  test("sends every API request under the configured base path", async ({ page, newUser }) => {
    const user = await newUser({ settled: true });
    const calls: string[] = [];
    page.on("request", (r) => {
      const { pathname } = new URL(r.url());
      if (pathname.includes("/api/")) calls.push(pathname);
    });

    await page.goto("./");
    await signIn(page, user.username, user.password);
    // Signing in settles into the shell, which lists the User's Connections.
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();

    expect(calls).toContain("/heapstash/api/auth/login");
    expect(calls).toContain("/heapstash/api/connections");
    expect(calls.filter((p) => !p.startsWith("/heapstash/api/"))).toEqual([]);
  });
});
