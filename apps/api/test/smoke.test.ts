import { afterAll, beforeAll, expect, test } from "vitest";
import { startHarness, type Harness } from "./harness.js";

let h: Harness;
beforeAll(async () => { h = await startHarness(); });
afterAll(async () => { await h.close(); });

test("health endpoint reports ok through the proxy path too", async () => {
  expect((await h.client().get("/health")).json()).toEqual({ status: "ok" });
  expect((await h.client().get("/api/health")).statusCode).toBe(200);
});
