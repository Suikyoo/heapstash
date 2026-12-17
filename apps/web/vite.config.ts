import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The prefix the app is served under, baked in at build time (WEB_BASE_PATH; see
// .env.example). Every asset URL and every API call is emitted under it, so a
// reverse proxy can mount the app at a sub-path. Changing it means rebuilding.
// Accepts "heapstash", "/heapstash" or "/heapstash/"; defaults to the domain root.
function basePath(raw = process.env.WEB_BASE_PATH ?? ""): string {
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, "");
  return trimmed === "" ? "/" : `/${trimmed}/`;
}

const base = basePath();
const api = "http://localhost:3000";

// The dev server answers both spellings: "/api" for a default build, and the prefixed
// path the bundle actually emits once a base is set, stripped the way the proxy does.
const proxy: Record<string, string | { target: string; rewrite: (path: string) => string }> = { "/api": api };
if (base !== "/") proxy[`${base}api`] = { target: api, rewrite: (path) => path.slice(base.length - 1) };

export default defineConfig({
  base,
  plugins: [react()],
  server: { proxy },
});
