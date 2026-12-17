# Deploying Heapstash

Runbook for a person or agent deploying Heapstash with Docker Compose. Everything below was run on this repository; the HTTPS profile was verified with Caddy's internal CA on `localhost`.

## What runs

| Service | Image | Role |
|---|---|---|
| `postgres` | `postgres:17-alpine` | App data (Users, Connections, Grants, sessions, audit). Volume `postgres-data`. |
| `api` | built from `apps/api` | Fastify API on port 3000 (internal only). |
| `web` | built from `apps/web` | nginx serving the React app and proxying `/api/` to `api`. Publishes no host port; joins the external `local-net` network as `heapstash`. |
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
| `WEB_BASE_PATH` | no | Sub-path the app is served under, baked into the bundle at build time. Default `/` (domain root). Set `/heapstash` to match the LAN hub route; rebuild after changing it. |
| `TRUST_PROXY_HOPS` | no | Proxies in front of the API that append `X-Forwarded-For`. Default 2, correct for both fronts: LAN hub then `web` nginx, or Caddy then `web` nginx. Wrong values corrupt the audit log and the per-IP login limiter. |
| `SITE_ADDRESS`, `COOKIE_SECURE` | HTTPS profile | See step 3. |
| `SESSION_IDLE_MINUTES` | no | Default 30. Sign-in idle window. The session cookie's Max-Age follows it and is refreshed on each request, so a long value (for example 10080 for 7 days) also survives a browser restart. There is no absolute session cap. |
| `LOGIN_MAX_FAILURES`, `LOGIN_WINDOW_MINUTES` | no | Defaults 5 failures per username (4x per IP) inside 15 minutes, then 429. |
| `UPLOAD_MAX_BYTES`, `ZIP_CAP_BYTES` | no | Defaults 2 GiB per upload, 5 GiB per zip download. |
| `SFTP_IDLE_SECONDS`, `SFTP_SESSION_CAP` | no | Defaults 60 s pooled-session idle, 5 concurrent sessions per Connection. |
| `MIN_PASSWORD_LENGTH` | no | Default 12. Enforced by the API; the web app reads it from the session, so no rebuild. |

**Back up `secrets/master_key` separately from the database.** If it is lost, every Connection credential must be re-entered. Never commit `secrets/` or `.env` (both are git-ignored).

## 2. Start (plain HTTP)

The hub that fronts this stack (`~/compose/sailor`) owns the external `local-net` network, so bring it up first; `web` joins that network as `heapstash` and publishes no host port of its own.

```sh
docker compose up -d --build --wait
curl -fsS http://localhost/heapstash/api/health
```

`--wait` returns when `postgres`, `api` and `web` report healthy. The API refuses to start if the master key is unreadable or not 32 bytes, or if the database is empty and `ADMIN_*` is unset. Migrations apply automatically at start.

Open `http://<host>/heapstash/`, sign in with `ADMIN_USERNAME` and `ADMIN_BOOTSTRAP_PASSWORD`, and set a new password when prompted.

The hub needs a route for this stack. Its routes are generated from a manifest, not hand-written, so add to `~/compose/sailor/apps.toml`:

```toml
[apps.heapstash]
blurb    = "SFTP web drive"
upstream = "heapstash:80"
strip    = true
```

Then `cd ~/compose/sailor && ./apply`. `strip = true` is what makes the hub remove the `/heapstash` prefix before proxying, which is why the app must be *built* with `WEB_BASE_PATH=/heapstash`: the bundle emits its asset and API URLs under the prefix, and the hub takes it off on the way in. Do not hand-edit the hub's `nginx.conf` — `./apply` regenerates the routes and your edit is lost.

Two things that file does own, and that this app needs: `client_max_body_size` must be at least 2 GiB to match `UPLOAD_MAX_BYTES` (it ships smaller), and buffering must stay off with hour-long timeouts, or large uploads and zip downloads break at the hub rather than in Heapstash.

`e2e/subpath-proxy.conf` stands in for the generated route during tests. It must keep matching three things: the prefix, the `rewrite ... break` that strips it, and the `heapstash:80` upstream alias. It deliberately does not mirror the hub's shared settings.

Plain HTTP is for LAN use only. Browsers will send the session cookie unencrypted.

## 3. Production: HTTPS

1. In `.env` set `SITE_ADDRESS=drive.example.com` (DNS must point at the host and ports 80 and 443 must be reachable for certificate issuance) and `COOKIE_SECURE=true`. `TRUST_PROXY_HOPS` already defaults to 2 (Caddy, then nginx).

   This profile needs `web` off the LAN hub's network: `compose.yaml` puts `web` on the external `local-net`, so on a host without the hub stack, plain `up` fails before Caddy is considered. Drop that `networks` entry, or point it at whatever network fronts the host.
2. Start with the profile:

   ```sh
   docker compose --profile https up -d --build --wait
   curl -fsS https://drive.example.com/api/health
   ```
3. Build with `WEB_BASE_PATH=/` (or leave it unset): Caddy serves the app at the domain root, not under the LAN sub-path. The `web` service publishes no host port, so there is no plain-HTTP port to close — but if you ever add one back, read this first.

   **A host firewall does not close a published port.** Publishing `3838:80` makes Docker write a DNAT rule in the `nat` table's PREROUTING chain that rewrites the destination to the container's address before routing. The packet is then transit traffic and traverses FORWARD, where Docker installs its own ACCEPT rules — it never enters INPUT, which is the only chain a typical host firewall filters. Verified on a NixOS host: with `networking.firewall.allowedTCPPorts` not yet containing 3838, the published port answered on every interface, including the LAN and Tailscale addresses. The same applies to ufw and firewalld unless you add rules to Docker's `DOCKER-USER` chain. **The port binding is the access control, not the firewall.**
4. Caddy is configured in `deploy/Caddyfile` for 2 GiB bodies, 2 h body timeouts and unbuffered streaming. Certificates persist in volume `caddy-data`. With `SITE_ADDRESS=localhost` Caddy uses its own internal CA, so browsers warn.

If you front Heapstash with your own proxy instead of Caddy, set `TRUST_PROXY_HOPS` to the number of proxies in front of the API, disable request and response buffering, allow bodies of at least 2 GiB, and use timeouts of at least an hour.

### Behind a tunnel instead of Caddy

To publish through a tunnel (Cloudflare Tunnel, Tailscale Funnel, or any proxy on its own Docker network), skip the `https` profile: the tunnel terminates TLS, so Caddy is redundant.

1. `web` already publishes no host port, so there is nothing to remove — and per the warning in step 3, a published port is what actually exposes plain HTTP, firewall or not.
2. Point `web` at the tunnel's network instead of the LAN hub's, by editing the `local-net` entry in `compose.yaml`:

   ```yaml
   web:
     networks:
       default: {}            # keep: web still has to reach api
       tunnel-net:
         aliases: [heapstash]

   networks:
     tunnel-net:
       external: true
   ```

   Point the tunnel's ingress at `http://heapstash:80`. Keep `default` in the list: naming any network replaces the implicit default, and dropping it cuts `web` off from `api`. A tunnel usually serves the app at a domain root, so build with `WEB_BASE_PATH=/`.
3. In `.env` set `COOKIE_SECURE=true`. The tunnel serves HTTPS, so the session cookie must be `Secure`; leaving it `false` ships the cookie in the clear to anyone on the path.
4. Set `TRUST_PROXY_HOPS` to the number of proxies **in front of the API that append `X-Forwarded-For`** — the tunnel daemon and the `web` nginx are two, but an edge network ahead of the daemon may add another. Do not guess: sign in, then check Administration, Audit log. The login row must show the real client address. A Docker bridge address (`172.x`) means the value is too low; an address a client could have spoofed means it is too high. Rate limiting and the audit trail are both only as honest as this number.
5. Confirm no host port crept back in: `docker compose ps` must show no `0.0.0.0:...->80/tcp` mapping for `web`.

Large uploads and zip downloads need the same treatment as any proxy: no request or response buffering, bodies of at least 2 GiB, and timeouts of at least an hour. Cloudflare Tunnel streams by default, but the free plan caps request bodies at 100 MB, which is below this app's 2 GiB upload target — lower `UPLOAD_MAX_BYTES` to match, or expect large uploads to fail at the edge rather than in Heapstash.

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
| `network local-net declared as external, but could not be found` | The hub stack is down. `cd ~/compose/sailor && docker compose up -d`, then retry. |
| Assets or API calls 404 under `/heapstash/` | The image was built with the wrong base. Check `WEB_BASE_PATH` in `.env`, then `docker compose up -d --build` — the base is baked in, so a restart alone will not pick it up. |
| HTTPS sign-in loops back to the form | `COOKIE_SECURE=true` over plain HTTP, or `TRUST_PROXY_HOPS` wrong. Use the HTTPS address. |
| 429 "Too many failed sign-in attempts" | 5 failures per username (20 per IP) in 15 minutes. Wait 15 minutes. Restarting does not clear it: the limit is counted from the audit log. |
| Uploads or downloads cut off behind your own proxy | Proxy buffering or timeouts. See step 3. |

## 7. Verify a deployment

Smoke check by hand: sign in, change password, add and trust a Connection, grant yourself access, upload a file, download it, delete it. The automated browser suite (`e2e/`, see README) covers sign-in and the sub-path deployment, and must never target a live stack, because it creates Users. It does not browse a Connection's Entries, under a prefix or otherwise: the download, upload and preview URLs are built the same way as the calls it does cover, but no test exercises them, so the hand smoke check above is the only thing that does.
