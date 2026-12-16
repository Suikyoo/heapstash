import { test, expect } from "../fixtures.js";
import type { Page } from "@playwright/test";

const MIN_PASSWORD = Number(process.env.MIN_PASSWORD_LENGTH ?? 12); // same variable compose passes to the API
const DARK_CANVAS = "rgb(29, 29, 27)";
const LIGHT_CANVAS = "rgb(253, 253, 251)";

const canvas = (page: Page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
const noHorizontalScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

async function signIn(page: Page, username: string, password: string) {
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
}

test.describe("sign-in", () => {
  test("rejects an unknown User with an actionable error and keeps the form usable", async ({ page }) => {
    await page.goto("/");
    await signIn(page, `nobody-${Date.now()}`, "wrong-password-123");
    const alert = page.getByRole("alert");
    await expect(alert).toContainText("Invalid username or password");
    await expect(alert).toContainText(/check|ask an admin/i);
    await expect(page.getByLabel("Password", { exact: true })).toBeFocused();
    await expect(page.getByLabel("Password", { exact: true })).toHaveValue("");
    await expect(page.getByRole("button", { name: "Sign in" })).toBeDisabled();
  });

  test("signs in a settled User, then signs out and back to the form", async ({ page, newUser }) => {
    const user = await newUser({ settled: true });
    await page.goto("/");
    await signIn(page, user.username, user.password);
    await expect(page.getByText(user.username).first()).toBeVisible();
    await expect(page.getByRole("heading", { name: "Sign in" })).toHaveCount(0);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  });

  test("never asks for SFTP credentials", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByLabel(/sftp|private key|passphrase|host/i)).toHaveCount(0);
    await expect(page.getByLabel("Username")).toHaveAttribute("autocomplete", "username");
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("autocomplete", "current-password");
  });

  test("keyboard: Tab order, visible focus, Enter submits", async ({ page, newUser }) => {
    const user = await newUser({ settled: true });
    await page.goto("/");
    const username = page.getByLabel("Username");
    await expect(username).toBeFocused();
    await username.fill(user.username);
    await page.keyboard.press("Tab");
    const password = page.getByLabel("Password", { exact: true });
    await expect(password).toBeFocused();
    const outline = await password.evaluate((el) => getComputedStyle(el).outlineStyle + " " + getComputedStyle(el).outlineWidth);
    expect(outline).not.toMatch(/none|^\S+ 0px/);
    await password.fill(user.password);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
  });

  test("shows an expiry notice when the server drops the session", async ({ page, newUser }) => {
    const user = await newUser({ settled: true });
    await page.goto("/");
    await signIn(page, user.username, user.password);
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    // Server-side session loss: clearing the cookie makes every later API call fail with 401.
    await page.context().clearCookies();
    await page.getByRole("button", { name: "Change password" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Current password").fill(user.password);
    await dialog.getByLabel("New password", { exact: true }).fill("another-long-password-1");
    await dialog.getByLabel("Confirm new password").fill("another-long-password-1");
    await dialog.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await expect(page.getByText(/session expired/i)).toBeVisible();
  });
});

test.describe("required password change", () => {
  test("gates browsing until the new password is accepted", async ({ page, newUser }) => {
    const user = await newUser();
    await page.goto("/#/admin/users");
    await signIn(page, user.username, user.password);

    await expect(page.getByRole("heading", { name: "Change your password" })).toBeVisible();
    await expect(page.getByText(new RegExp(`at least ${MIN_PASSWORD} characters`, "i"))).toBeVisible();
    await expect(page.getByRole("navigation")).toHaveCount(0);
    await expect(page.getByLabel(/sftp|private key|passphrase/i)).toHaveCount(0);

    await page.reload(); // gate survives reload
    await expect(page.getByRole("heading", { name: "Change your password" })).toBeVisible();

    const current = page.getByLabel("Current password");
    const next = page.getByLabel("New password", { exact: true });
    const confirm = page.getByLabel("Confirm new password");
    await current.fill(user.password);
    await next.fill("short");
    await confirm.fill("short");
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByRole("alert")).toContainText(`at least ${MIN_PASSWORD} characters`);

    await next.fill("a-long-enough-password");
    await confirm.fill("a-different-password");
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByRole("alert")).toContainText("do not match");

    await current.fill("not-my-current-password");
    await confirm.fill("a-long-enough-password");
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByRole("alert")).toContainText(/current password is incorrect/i);

    await current.fill(user.password);
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Change your password" })).toHaveCount(0);
    // A non-admin deep link to Administration falls back to Home.
    await expect(page).not.toHaveURL(/admin/);
  });

  test("can sign out instead of changing the password", async ({ page, newUser }) => {
    const user = await newUser();
    await page.goto("/");
    await signIn(page, user.username, user.password);
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  });
});

test.describe("Flint foundation", () => {
  test("wordmark is named Heapstash and the font is the bundled IBM Plex Mono at 12 px", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("img", { name: "Heapstash" })).toBeVisible();
    const loaded = await page.evaluate(async () => {
      await document.fonts.ready;
      return {
        plex: document.fonts.check('500 12px "IBM Plex Mono"'),
        faces: [...document.fonts].filter((f) => f.family.replace(/"/g, "") === "IBM Plex Mono" && f.status === "loaded").length,
        size: getComputedStyle(document.querySelector("label")!).fontSize,
        family: getComputedStyle(document.body).fontFamily,
      };
    });
    expect(loaded.plex).toBe(true);
    expect(loaded.faces).toBeGreaterThan(0);
    expect(loaded.size).toBe("12px");
    expect(loaded.family).toContain("IBM Plex Mono");
  });

  test("starts dark regardless of the OS preference, switches to light and remembers it", async ({ browser }) => {
    const ctx = await browser.newContext({ colorScheme: "light" });
    const page = await ctx.newPage();
    await page.goto("/");
    expect(await canvas(page)).toBe(DARK_CANVAS);
    await page.getByRole("button", { name: /light/i }).click();
    expect(await canvas(page)).toBe(LIGHT_CANVAS);
    await page.reload();
    expect(await canvas(page)).toBe(LIGHT_CANVAS);
    await page.getByRole("button", { name: /dark/i }).click();
    await page.reload();
    expect(await canvas(page)).toBe(DARK_CANVAS);
    await ctx.close();
  });

  for (const theme of ["dark", "light"] as const) {
    test(`sign-in is stable (${theme})`, async ({ page }) => {
      await page.goto("/");
      if (theme === "light") await page.getByRole("button", { name: /light/i }).click();
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready);
      await expect(page.getByRole("main")).toHaveScreenshot(`sign-in-${theme}.png`, { animations: "disabled", caret: "hide" });
    });
  }

  for (const width of [320, 390]) {
    test(`sign-in fits ${width}px with 16px editable text`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await page.goto("/");
      expect(await noHorizontalScroll(page)).toBe(true);
      await expect(page.getByRole("button", { name: "Sign in" })).toBeInViewport();
      const box = await page.getByRole("button", { name: "Sign in" }).boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(await page.getByLabel("Username").evaluate((el) => getComputedStyle(el).fontSize)).toBe("16px");
    });
  }

  test("survives 200% text zoom at 320px", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 });
    await page.goto("/");
    await page.evaluate(() => { document.documentElement.style.fontSize = "200%"; });
    expect(await noHorizontalScroll(page)).toBe(true);
    await page.getByLabel("Password", { exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByRole("button", { name: "Sign in" })).toBeAttached();
    const size = await page.getByLabel("Username").evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(size).toBeGreaterThan(20);
  });

  test("text and controls meet AA contrast in both themes", async ({ page }) => {
    await page.goto("/");
    for (const theme of ["dark", "light"]) {
      if (theme === "light") await page.getByRole("button", { name: /light/i }).click();
      const ratios = await page.evaluate(() => {
        const parse = (c: string) => c.match(/[\d.]+/g)!.slice(0, 3).map(Number);
        const lum = ([r, g, b]: number[]) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
        const ratio = (a: string, b: string) => { const [x, y] = [lum(parse(a)), lum(parse(b))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
        const card = getComputedStyle(document.querySelector("form")!).backgroundColor;
        const out: Record<string, number> = {};
        for (const [name, el] of [["label", document.querySelector("label")!], ["heading", document.querySelector("h1")!]] as const) out[name] = ratio(getComputedStyle(el).color, card);
        const input = document.querySelector("input")!, s = getComputedStyle(input);
        out.inputBorder = ratio(s.borderTopColor, card);
        const btn = document.querySelector("button[type=submit]")!, b = getComputedStyle(btn);
        out.button = ratio(b.color, b.backgroundColor);
        return out;
      });
      expect(ratios.label, theme).toBeGreaterThanOrEqual(4.5);
      expect(ratios.heading, theme).toBeGreaterThanOrEqual(4.5);
      expect(ratios.inputBorder, theme).toBeGreaterThanOrEqual(3);
      expect(ratios.button, theme).toBeGreaterThanOrEqual(4.5);
    }
  });
});
