# Shared service credential per Connection

The app reaches each Connection with one admin-supplied service credential (private key or password), stored encrypted in Postgres. Users never supply SFTP credentials. The app enforces per-User access through Grants.

We considered pass-through (each User enters own SFTP credentials at login). That gives the remote server true per-user identity and audit, but forces every User to hold SFTP credentials, and the app would have to keep them in session memory. Rejected for a small team that wants Drive-like simplicity.

Consequences: the remote server sees one identity, so the app audit log is the only per-User record. The app is the sole access-control layer for Grants. A compromised app or master key exposes every Connection credential, so the master key lives in a Docker secret file, outside the database.
