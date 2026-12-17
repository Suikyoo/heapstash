import { test, expect, signIn } from "../fixtures.js";
import { SUBPATH_BASE_URL } from "../stack.js";

// This project's baseURL is the sub-path itself, so navigations are relative to it:
// "./" is the app root as the LAN hub serves it. The prefix is derived from that one
// setting rather than written out, so pointing E2E_SUBPATH_BASE_URL at another route
// moves the assertions with it.
const PREFIX = new URL(SUBPATH_BASE_URL).pathname;

// Chromium probes /favicon.ico at the origin root, outside the prefix, and the app
// declares no icon. That 404 is the proxy behaving correctly, not a routing failure.
const incidental = (pathname: string) => pathname === "/favicon.ico";

test.describe("sub-path deployment", () => {
  test("a User signs in behind a prefix-stripping proxy with nothing failing to load", async ({ page, newUser }) => {
    const user = await newUser({ settled: true });
    // A 404 means a URL the app emitted did not survive the prefix; a 5xx means the
    // request reached the API but broke. A 401 does not count: that is how the app
    // discovers nobody is signed in yet.
    const unrouted: string[] = [];
    page.on("response", (r) => {
      const { pathname } = new URL(r.url());
      if (incidental(pathname)) return;
      if (r.status() === 404 || r.status() >= 500) unrouted.push(`${r.status()} ${pathname}`);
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
      const { pathname } = new URL(r.url());
      if (incidental(pathname)) return;
      if (["script", "stylesheet", "font", "image"].includes(r.resourceType())) assets.push(pathname);
    });

    await page.goto("./");
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    expect(assets.length).toBeGreaterThan(0);
    expect(assets.filter((p) => !p.startsWith(PREFIX))).toEqual([]);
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

    expect(calls).toContain(`${PREFIX}api/auth/login`);
    expect(calls).toContain(`${PREFIX}api/connections`);
    expect(calls.filter((p) => !p.startsWith(`${PREFIX}api/`))).toEqual([]);
  });
});
