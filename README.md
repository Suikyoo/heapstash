# Heapstash

A self-hosted web drive for SFTP servers. Admins define **Connections**; **Users** sign in with app accounts and browse, upload, download, organise and preview files according to their **Grants**. See `CONTEXT.md` for vocabulary, `docs/spec.md` for the spec and `docs/adr/` for decisions.

## Run

Full deployment runbook (HTTPS, operations, backup, troubleshooting): [docs/deploy.md](docs/deploy.md).

`web` publishes no host port: it is reached through the reverse proxy at `~/compose/sailor`, which owns the external `local-net` network. Bring that stack up first, or `up` fails with `network local-net declared as external, but could not be found`.

```sh
mkdir secrets
node -e "require('fs').writeFileSync('secrets/master_key', require('crypto').randomBytes(32))"   # back this file up separately
cp .env.example .env                                                                              # set ADMIN_*, POSTGRES_PASSWORD
docker compose up -d --build                                                                      # http://<host>/heapstash/
```

- First start seeds the Admin from `ADMIN_USERNAME` / `ADMIN_BOOTSTRAP_PASSWORD` (only when no Users exist) and forces a password change at first sign-in. The API refuses to start without a readable 32-byte master key, or without bootstrap credentials on an empty database.
- Migrations (`apps/api/src/db/migrations`) are applied automatically at start under an advisory lock.
- `docker compose --profile dev up -d` adds a demo SFTP server (`sftp-demo:22`, user `demo`, password `demo`, root path `/upload`).
- The web service publishes no host port. On the LAN it is reached through the reverse proxy at `~/compose/sailor`, which serves it at `http://<host>/heapstash/`; `WEB_BASE_PATH` in `.env` must match that route.
- `docker compose --profile https up -d` adds Caddy on :443 with long timeouts and unbuffered streaming. Set `SITE_ADDRESS`, `COOKIE_SECURE=true`, `TRUST_PROXY_HOPS=2`, and build with `WEB_BASE_PATH=/` since Caddy serves the app at the domain root.
- Health: `GET /api/health` through whichever front door serves the app, or `/health` on the API.

Losing the master key means every Connection credential must be re-entered.

## Tests

`npm test --workspace @heapstash/api` — runs the HTTP API against a real Postgres and a real disposable SFTP server started via Docker (`postgres:17-alpine`, `atmoz/sftp:alpine`). Browser journeys live in `e2e/` (Playwright, Chromium) and run against a disposable stack: `cd e2e && npm install && npx playwright install chromium && npm test`. `@playwright/test` is pinned exactly, because Playwright matches the browser *revision*: on a host that supplies its own browsers (`PLAYWRIGHT_BROWSERS_PATH`), a floating version finds none and every test fails to launch. Bump the pin and the browsers together. The run builds and starts its own compose project `heapstash-e2e` via the `e2e/compose.e2e.yaml` overlay (web at the domain root on port 18181, plus a second web image built under `/heapstash/` behind a prefix-stripping nginx on 18182, own volumes and master key), then removes it. Set `E2E_KEEP_STACK=1` to keep it, or `E2E_BASE_URL` and `E2E_SUBPATH_BASE_URL` to target a stack you already run (never a live one: tests create Users). Covered so far: sign-in, required password change, theme, typography, narrow viewports, and the sub-path deployment. Other screens stay manually smoke-tested (add Connection + trust host key, grant, upload, download, delete) until their Flint tickets land.

UI snapshots under `e2e/tests/__snapshots__` are recorded on Windows with Chromium; regenerate with `npx playwright test -u` after an intended visual change.

## Deviations from the spec

- The API uses plain `pg` queries with ordered SQL migrations, not Drizzle; the web app uses a small `useAsync` hook and plain CSS, not TanStack Query or Tailwind.
- The `dev` profile adds the demo SFTP server only (no hot-reload bind mounts).
- Browser tests cover sign-in, the required password change (ticket #19) and the sub-path deployment (ticket #37). The browser, admin and transfer screens are still manual-smoke only — including browsing a Connection's Entries under a sub-path, which no automated test reaches.
- `web` joins `local-net`, an external network owned by the reverse-proxy stack at `~/compose/sailor`, rather than publishing a host port. The spec's `compose.yaml` is otherwise self-contained; this one needs that stack up first.

## Third-party assets

IBM Plex Mono (SIL Open Font License 1.1) is bundled through `@fontsource/ibm-plex-mono`. The license ships at `licenses/IBM-Plex-Mono-OFL.txt` under whatever base the app was built with (`/licenses/...` at the domain root).
