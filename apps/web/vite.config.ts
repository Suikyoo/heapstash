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

export default defineConfig({
  base: basePath(),
  plugins: [react()],
  server: { proxy: { "/api": "http://localhost:3000" } },
});
