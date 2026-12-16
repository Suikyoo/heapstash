# Deploying Heapstash

Runbook for a person or agent deploying Heapstash with Docker Compose. Everything below was run on this repository; the HTTPS profile was verified with Caddy's internal CA on `localhost`.

## What runs

| Service | Image | Role |
|---|---|---|
| `postgres` | `postgres:17-alpine` | App data (Users, Connections, Grants, sessions, audit). Volume `postgres-data`. |
| `api` | built from `apps/api` | Fastify API on port 3000 (internal only). |
| `web` | built from `apps/web` | nginx serving the React app and proxying `/api/` to `api`. Published on `WEB_PORT` (default 8080). |
| `caddy` | `caddy:2-alpine` | Optional TLS front (profile `https`), ports 80 and 443. |
| `sftp-demo` | `atmoz/sftp:alpine` | Optional demo SFTP server (profile `dev`). Not for production. |

Requirements: Docker with Compose v2, outbound network on first build (npm, base images), Node 22 on the host only to generate the master key (any way of producing 32 random bytes works).

## 1. Prepare secrets and configuration

```sh
mkdir -p secrets
node -e "require('fs').writeFileSync('secrets/master_key', require('crypto').randomBytes(32))"
cp .env.example .env
```

Edit `.env`:

| Variable | Required | Meaning |
|---|---|---|
| `MASTER_KEY_FILE` | yes | Path to a file of exactly 32 raw bytes. Mounted as a Docker secret. Encrypts stored Connection credentials (AES-256-GCM). |
| `ADMIN_USERNAME`, `ADMIN_BOOTSTRAP_PASSWORD` | first start only | Seeds the first Admin when the database has no Users. The Admin must change this password at first sign-in. Min `MIN_PASSWORD_LENGTH` characters (default 12). Ignored afterwards. |
| `POSTGRES_PASSWORD` | yes in production | Defaults to `heapstash-dev`. Set a real value before the first start: changing it later does not change an existing database. |
| `WEB_PORT` | no | Host port for plain HTTP. Default 8080. |
| `SITE_ADDRESS`, `COOKIE_SECURE`, `TRUST_PROXY_HOPS` | HTTPS profile | See step 3. |
| `SESSION_IDLE_MINUTES` | no | Default 30. Sign-in idle window. The session cookie's Max-Age follows it and is refreshed on each request, so a long value (for example 10080 for 7 days) also survives a browser restart. There is no absolute session cap. |
| `LOGIN_MAX_FAILURES`, `LOGIN_WINDOW_MINUTES` | no | Defaults 5 failures per username (4x per IP) inside 15 minutes, then 429. |
| `UPLOAD_MAX_BYTES`, `ZIP_CAP_BYTES` | no | Defaults 2 GiB per upload, 5 GiB per zip download. |
| `SFTP_IDLE_SECONDS`, `SFTP_SESSION_CAP` | no | Defaults 60 s pooled-session idle, 5 concurrent sessions per Connection. |
| `MIN_PASSWORD_LENGTH` | no | Default 12. Enforced by the API; the web app reads it from the session, so no rebuild. |

**Back up `secrets/master_key` separately from the database.** If it is lost, every Connection credential must be re-entered. Never commit `secrets/` or `.env` (both are git-ignored).

## 2. Start (plain HTTP)

```sh
docker compose up -d --build --wait
curl -fsS http://localhost:8080/api/health
```

`--wait` returns when `postgres`, `api` and `web` report healthy. The API refuses to start if the master key is unreadable or not 32 bytes, or if the database is empty and `ADMIN_*` is unset. Migrations apply automatically at start.

Open `http://localhost:8080`, sign in with `ADMIN_USERNAME` and `ADMIN_BOOTSTRAP_PASSWORD`, and set a new password when prompted.

Plain HTTP is for local use only. Browsers will send the session cookie unencrypted.

## 3. Production: HTTPS

1. In `.env` set `SITE_ADDRESS=drive.example.com` (DNS must point at the host and ports 80 and 443 must be reachable for certificate issuance), `COOKIE_SECURE=true`, `TRUST_PROXY_HOPS=2` (Caddy, then nginx).
2. Start with the profile:

   ```sh
   docker compose --profile https up -d --build --wait
   curl -fsS https://drive.example.com/api/health
   ```
3. Do not expose `WEB_PORT` publicly. Either firewall it, or bind it to loopback by changing the `web.ports` entry in `compose.yaml` to `"127.0.0.1:${WEB_PORT:-8080}:80"`. With `COOKIE_SECURE=true` the plain-HTTP port cannot sign in anyway, but keep it closed.
4. Caddy is configured in `deploy/Caddyfile` for 2 GiB bodies, 2 h body timeouts and unbuffered streaming. Certificates persist in volume `caddy-data`. With `SITE_ADDRESS=localhost` Caddy uses its own internal CA, so browsers warn.

If you front Heapstash with your own proxy instead of Caddy, set `TRUST_PROXY_HOPS` to the number of proxies in front of the API, disable request and response buffering, allow bodies of at least 2 GiB, and use timeouts of at least an hour.

## 4. After deploy: connect an SFTP server

1. Sign in as Admin. Open Administration, Connections, add a Connection: host, port, username, root path, and a password or private key. This is the shared service credential (see `docs/adr/0001-shared-service-credential.md`). Users never see it.
2. Use Test. The first test shows the server's host key fingerprint. Compare it with the real server's, then explicitly trust it. A later change shows a changed-key warning with both fingerprints.
3. Create Users (Administration, Users) with a temporary password. They must change it at first sign-in.
4. Grant each User `read-only` or `read-write` per Connection (Administration, Access). Admin status does not grant file access.

For a demo, `docker compose --profile dev up -d` starts `sftp-demo`: host `sftp-demo`, port 22, user `demo`, password `demo`, root path `/upload`.

## 5. Operate

| Task | Command |
|---|---|
| Status | `docker compose ps` |
| Logs | `docker compose logs -f api` |
| Update to new code | `git pull && docker compose up -d --build --wait` (migrations run on start) |
| Stop, keep data | `docker compose down` |
| Back up database | `docker compose exec -T postgres pg_dump -U heapstash heapstash > heapstash.sql` |
| Restore | `docker compose exec -T postgres psql -U heapstash heapstash < heapstash.sql` |
| Destroy all data | `docker compose down -v` (also deletes Postgres and Caddy volumes; irreversible) |

Back up the database and `secrets/master_key` together; either alone is not enough to recover.

## 6. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `MASTER_KEY_FILE` error from compose | Variable unset or file missing. Check `.env` and that `secrets/master_key` exists. |
| `api` exits: "Master key file must contain exactly 32 raw bytes" | File was written as text or wrong length. Regenerate with the command in step 1 (only safe before any Connection credentials are stored). |
| `api` exits: bootstrap credentials missing | Empty database and `ADMIN_USERNAME` or `ADMIN_BOOTSTRAP_PASSWORD` unset. Set both, restart. |
| Cannot sign in after changing `ADMIN_BOOTSTRAP_PASSWORD` | Seeding runs once. The Admin already exists. Use Administration, Users, Reset password from another Admin, or `docker compose down -v` to start empty (destroys data). |
| Port 8080 already in use | Set `WEB_PORT` in `.env`. |
| HTTPS sign-in loops back to the form | `COOKIE_SECURE=true` over plain HTTP, or `TRUST_PROXY_HOPS` wrong. Use the HTTPS address. |
| 429 "Too many failed sign-in attempts" | 5 failures per username (20 per IP) in 15 minutes. Wait 15 minutes. Restarting does not clear it: the limit is counted from the audit log. |
| Uploads or downloads cut off behind your own proxy | Proxy buffering or timeouts. See step 3. |

## 7. Verify a deployment

Smoke check by hand: sign in, change password, add and trust a Connection, grant yourself access, upload a file, download it, delete it. The automated browser suite (`e2e/`, see README) covers sign-in only and must never target a live stack, because it creates Users.
