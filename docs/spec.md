# SFTP Web Drive — v1 spec

Status: DRAFT. Testing seams awaiting user confirmation. Not yet published to an issue tracker (none configured). Vocabulary follows `CONTEXT.md`; decision record in `docs/adr/0001-shared-service-credential.md`.

## Problem Statement

A small team keeps files on one or more SFTP servers. Reaching them needs an SFTP client, SSH credentials handed to every person, and no per-person control or record of who did what. Team members want a Google-Drive-like experience in the browser, and the admin wants to decide who can touch which server without distributing server credentials.

## Solution

A self-hosted web app, started with `docker compose up`. Admins define Connections to SFTP servers once. Users sign in with an app account, see the Connections they hold a Grant for, and browse, upload, download, organise and preview Entries in the browser. The app talks SFTP on their behalf using a shared service credential, enforces Grants, and records every action in an audit log.

## User Stories

### Accounts and sessions
1. As an Admin, I want the first Admin account seeded on first boot, so that I can sign in without an open registration page
2. As a seeded Admin, I want to be forced to change my password on first login, so that the bootstrap password does not linger
3. As an Admin, I want to create Users, so that only people I choose can enter
4. As an Admin, I want to disable or delete a User, so that departed people lose access immediately
5. As an Admin, I want to reset a User's password, so that locked-out people can recover
6. As a User, I want to sign in with username and password, so that I can reach my files
7. As a User, I want to sign out, so that a shared computer is safe
8. As a User, I want to change my own password, so that I control my credential
9. As an Admin, I want disabling a User to end their active sessions, so that access stops at once
10. As a User, I want my session to expire after inactivity, so that a forgotten tab is not a hole
11. As a User, I want repeated failed logins rate-limited, so that guessing passwords is impractical

### Connections
12. As an Admin, I want to add a Connection with host, port, username, root path and credential, so that Users can browse that server
13. As an Admin, I want to supply either a private key (with optional passphrase) or a password, so that I can match what the server accepts
14. As an Admin, I want the app to show the server's host key fingerprint on first connect and ask me to confirm it, so that I do not trust an impostor
15. As an Admin, I want the host key pinned after confirmation and connections refused if it changes, so that a later MITM is blocked
16. As an Admin, I want a "test connection" action, so that I find misconfiguration before Users do
17. As an Admin, I want to edit a Connection, so that I can rotate credentials or change root path
18. As an Admin, I want to re-confirm a changed host key deliberately, so that legitimate server rebuilds work
19. As an Admin, I want to delete a Connection, so that retired servers disappear from the app
20. As an Admin, I want credentials never displayed after saving, so that they cannot leak through the UI
21. As an Admin, I want a root path per Connection, so that Users can only reach the intended subtree

### Grants
22. As an Admin, I want to give a User none, read-only, or read-write on a Connection, so that access matches their role
23. As an Admin, I want to see a matrix of Users against Connections, so that I can audit access at a glance
24. As an Admin, I want Grant changes to take effect on the User's next request, so that revocation is immediate
25. As a User, I want to see only Connections I hold a Grant for, so that the interface is not cluttered
26. As a read-only User, I want write actions hidden or disabled, so that I am not offered what I cannot do

### Browsing
27. As a User, I want to open a Connection and list its Entries, so that I can find my files
28. As a User, I want breadcrumbs, so that I can jump to a parent folder
29. As a User, I want name, size, modified time and kind shown, so that I can tell Entries apart
30. As a User, I want to sort by name, size, or modified time, so that I can find recent or large Entries
31. As a User, I want large folders loaded in pages, so that a folder with thousands of Entries stays responsive
32. As a User, I want links shown as links and never followed, so that I cannot be led outside the root path
33. As a User, I want a refresh action, so that I see changes made outside the app
34. As a User, I want clear errors when a folder is unreachable or the server is down, so that I know what to do next

### Transfers
35. As a User with write access, I want to drag files into the browser window to upload, so that it feels like Drive
36. As a User with write access, I want an upload button as an alternative, so that I am not forced to drag
37. As a User, I want per-file upload progress and cancel, so that I can watch and abort big transfers
38. As a User, I want an upload to appear in the folder only when complete, so that no one sees half a file
39. As a User, I want a name conflict on upload to ask me to Replace or Keep both, so that I never lose data silently
40. As a User, I want to download a file, so that I can use it locally
41. As a User, I want to download a folder as a zip, so that I can take a whole tree
42. As a User, I want an oversize zip request refused with a clear message, so that I am not surprised by a stalled download
43. As a User, I want files up to about 2 GB to transfer without browser memory blowup, so that big files work
44. As a User, I want a failed upload cleaned up, so that no stray partial file remains

### Organising
45. As a User with write access, I want to create a folder, so that I can organise
46. As a User with write access, I want to rename an Entry, so that I can fix names
47. As a User with write access, I want to move Entries by drag and drop or menu, so that I can reorganise
48. As a User with write access, I want to move several selected Entries at once, so that bulk work is fast
49. As a User with write access, I want to delete Entries, so that I can clean up
50. As a User deleting, I want a confirmation naming the Entry and item count, so that I do not delete by mistake
51. As a User, I want a name conflict on rename or move rejected with a clear message, so that nothing is overwritten
52. As a User, I want multi-select and a context menu, so that actions are close to hand
53. As a User, I want invalid names (slashes, `..`, empty) rejected, so that I cannot escape the root path

### Preview
54. As a User, I want to preview images, PDFs and text up to 5 MB inline, so that I skip a download
55. As a User, I want other or larger files to offer download instead, so that I am never shown a broken preview
56. As a User, I want SVG treated as an image only, so that a hostile file cannot run script in my session

### Audit
57. As an Admin, I want every upload, download, mkdir, rename, move and delete logged with User, Connection, path, time and result, so that I can answer "who did this"
58. As an Admin, I want logins, failed logins, User, Grant and Connection changes logged, so that administration is traceable
59. As an Admin, I want to filter the audit log by User, Connection, action and date, so that I can investigate
60. As a User, I want no access to the audit log, so that others' activity stays private

### Operations
61. As an Operator, I want `docker compose up` to start `web`, `api` and `postgres` with no other install, so that setup is quick
62. As an Operator, I want an `https` profile adding a TLS-terminating proxy, so that I can expose it safely
63. As a Developer, I want a `dev` profile adding a demo SFTP server and hot reload, so that I can work without a real server
64. As an Operator, I want the master key supplied as a Docker secret file, so that it never sits in the database or an image
65. As an Operator, I want database migrations applied automatically at start, so that upgrades need no manual step
66. As an Operator, I want a health endpoint, so that compose and monitors can check liveness
67. As an Operator, I want the app to refuse to start without a readable master key, so that credentials are never stored unprotected
68. As an Admin, I want the SFTP session count per Connection capped, so that the app does not exhaust the remote server

## Implementation Decisions

- **Shape**: three compose services in one `compose.yaml`: `web` (static React build served by nginx, proxies the API path to `api`, single origin so no CORS), `api` (TypeScript Node backend), `postgres` (named volume). Profiles: `dev` adds a demo SFTP server and hot-reload bind mounts; `https` adds a TLS proxy (Caddy). Default `up` runs the three core services only.
- **Stack**: Fastify, Drizzle ORM with Postgres and drizzle-kit migrations, zod for validation, SSH2-based SFTP client. React with Vite, TanStack Query, Tailwind. npm workspaces monorepo with separate api and web packages.
- **Identity**: local Users, argon2id password hashes. Server-side session rows in Postgres, httpOnly secure cookie, SameSite=Lax, CSRF token on every state-changing request. No self-registration. First Admin seeded from a secret or env value only when the User table is empty, with forced password change.
- **Connection**: host, port, username, root path, credential (private key with optional passphrase, or password), pinned host key. Credential stored as AES-256-GCM ciphertext, random nonce per value. Master key is the secret encryption key (not a salt), read from a Docker secret file. App refuses to start without it. Credentials are write-only through the API.
- **Host keys**: trust on first use. First connect returns the fingerprint to the Admin, who confirms to pin. Any later mismatch refuses the connection until an Admin re-confirms.
- **Grant**: one row per User per Connection, level none / read-only / read-write. Checked on every request, no caching beyond the request, so revocation is immediate. Grants only restrict; they never exceed what the service account can do remotely (see ADR 0001).
- **Path safety**: every request path is a root-relative Entry path, resolved against the Connection root path. Reject `..`, absolute paths, empty or slash-containing names, and anything resolving outside root. Symlinks are listed as kind "link" and never followed.
- **SFTP sessions**: pool per Connection, cap configurable (default 5), idle timeout 60 s, reconnect on failure, requests queue when the cap is reached. Pool is in-memory per `api` instance.
- **Transfers**: stream in both directions, never buffer a whole file. Download supports HTTP Range. Upload is a single streamed request to a temporary remote name, renamed into place on success, removed on failure or cancel. Target maximum about 2 GB, no resumable upload. Folder download streams a zip on the fly with no temp file, cap configurable (default 5 GB), needs read Grant.
- **Conflicts**: upload, rename, move onto an existing name returns 409. The UI offers Replace or Keep both only for upload; rename and move conflicts are simply rejected.
- **Delete**: permanent and recursive, no trash. UI confirmation names the Entry and count. Audit-logged.
- **Listing**: paginated, sortable server-side by name, size, modified.
- **Preview**: images (png, jpg, gif, webp, svg as image only), PDF, text and code up to 5 MB. SVG never inlined. Preview responses carry a restrictive content type and `nosniff`.
- **Audit log**: Postgres table. Records User, Connection, action, path (and destination for move/rename), time, result. Covers file actions, logins and failed logins, and User/Grant/Connection administration. Admin-only read, filterable, retained indefinitely in v1.
- **API contract**: JSON over HTTP for management and listing; raw streaming bodies for file upload and download; errors use consistent status codes (401 unauthenticated, 403 no Grant, 404 missing, 409 conflict, 413 over cap, 502 remote unreachable) with a machine-readable code and human message.
- **Modules (deep, narrow interfaces)**:
  - Connection vault: encrypt/decrypt credentials with the master key.
  - Remote filesystem: given a Connection and a root-relative Entry path, list, stat, read stream, write stream, mkdir, rename, delete. Owns pooling, host-key check, path resolution and confinement.
  - Access control: answers "may this User do this level of action on this Connection" from Grants.
  - Auth/session: login, session, CSRF, password policy.
  - Audit: append and query.
  - HTTP layer: thin; composes the modules above.

## Testing Decisions

- Good test: exercises external behaviour through a public interface and asserts on observable outcomes (HTTP responses, remote file state, audit rows), never on internals such as pool size bookkeeping or SQL shape.
- **Proposed seams (awaiting user confirmation)**:
  1. **Primary seam: the HTTP API**, run against a real Postgres and a real disposable SFTP server container in test. Covers auth, Grants, path confinement, transfers, conflicts, audit and zip end to end. This is the highest seam and carries almost all coverage.
  2. **Secondary seam: the web UI via browser automation**, a small smoke suite only (sign in, browse, upload, download, delete with confirm). Not duplicating API assertions.
  - No separate unit seam on the Connection vault, Remote filesystem or Access control modules. Their behaviour is reached through the API seam. Exception to consider: path resolution and credential encryption are security-critical and may justify a narrow property-style test if a bug cannot be provoked through the API.
- Prior art: none, greenfield. Vitest is the runner. The test SFTP server is the same demo image used by the `dev` profile.
- Security-focused cases to include through the API seam: `..` and absolute path escape attempts, symlink pointing outside root, host key change, read-only User attempting a write, disabled User with a live session, concurrent requests over the pool cap, upload cancelled mid-stream leaves no partial file.

## Out of Scope

- Search, share links (public or expiring), trash/undo, file versioning, real-time sync or live updates.
- Resumable upload, files much beyond 2 GB.
- Per-User SFTP credentials (pass-through), path-scoped Grants, groups or roles beyond Admin/User.
- SSO/OIDC, 2FA, self-registration.
- Cross-Connection move, server-side copy, grid view, keyboard navigation beyond basics.
- Horizontal scaling of `api`, audit log purging.

## Further Notes

- Accepted limits: remote server sees a single service identity; anyone with direct SFTP access bypasses Grants; all bytes proxy through `api`; reverse proxy must disable buffering and allow long timeouts for large transfers.
- Master key loss means every stored Connection credential must be re-entered. Back the key up separately from the database.
- Later candidates in rough order: OIDC, resumable upload, search, share links, trash, grid view, path-scoped Grants.
