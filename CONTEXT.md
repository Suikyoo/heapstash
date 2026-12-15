# SFTP Web Drive

A web app that lets a small team browse and manage files on SFTP servers through a Google-Drive-like interface.

## Language

**Connection**:
An SFTP server target defined by an Admin, with the service credential the app uses to reach it and a root path that confines everything a User can reach. Users browse Connections; they never see its credential.
_Avoid_: Server, host, drive, mount

**User**:
A person with a local account in the app. Authenticates to the app only, never to an SFTP server.
_Avoid_: Account, member

**Admin**:
A User who defines Connections and manages Users.
_Avoid_: Owner, superuser

**Grant**:
A rule giving one User an access level on one Connection: none, read-only, or read-write. Admin manages Grants.
_Avoid_: Permission, role, ACL

**Entry**:
A file, folder, or link on a Connection, addressed by its path relative to the Connection's root path. A link (remote symlink) is shown but never followed.
_Avoid_: Item, node, object
