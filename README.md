# Heapstash

A self-hosted web drive for SFTP servers. Admins define **Connections**; **Users** sign in with app accounts and browse, upload, download, organise and preview files according to their **Grants**. See `CONTEXT.md` for vocabulary, `docs/spec.md` for the spec and `docs/adr/` for decisions.

## Run

```sh
mkdir secrets
node -e "require('fs').writeFileSync('secrets/master_key', require('crypto').randomBytes(32))"   # back this file up separately
cp .env.example .env                                                                              # set ADMIN_*, POSTGRES_PASSWORD
docker compose up -d --build                                                                      # http://localhost:8080
```

- First start seeds the Admin from `ADMIN_USERNAME` / `ADMIN_BOOTSTRAP_PASSWORD` (only when no Users exist) and forces a password change at first sign-in. The API refuses to start without a readable 32-byte master key, or without bootstrap credentials on an empty database.
- Migrations (`apps/api/src/db/migrations`) are applied automatically at start under an advisory lock.
- `docker compose --profile dev up -d` adds a demo SFTP server (`sftp-demo:22`, user `demo`, password `demo`, root path `/upload`).
- `docker compose --profile https up -d` adds Caddy on :443 with long timeouts and unbuffered streaming. Set `SITE_ADDRESS`, `COOKIE_SECURE=true`, `TRUST_PROXY_HOPS=2` and do not use the plain-HTTP port.
- Health: `GET /api/health` (through the web port) or `/health` on the API.

Losing the master key means every Connection credential must be re-entered.

## Tests

`npm test --workspace @heapstash/api` — runs the HTTP API against a real Postgres and a real disposable SFTP server started via Docker (`postgres:17-alpine`, `atmoz/sftp:alpine`). The web UI was smoke-tested manually in a browser (sign-in, forced password change, add Connection + trust host key, grant, upload, download, delete with confirm); there is no automated browser suite yet.

## Deviations from the spec

- The API uses plain `pg` queries with ordered SQL migrations, not Drizzle; the web app uses a small `useAsync` hook and plain CSS, not TanStack Query or Tailwind.
- The `dev` profile adds the demo SFTP server only (no hot-reload bind mounts).
- No automated browser smoke suite yet (manual smoke only).
