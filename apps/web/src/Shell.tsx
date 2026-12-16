import { useCallback, useEffect, useState } from "react";
import { HardDrive, KeyRound, LogOut, Menu, ScrollText, Server, ShieldCheck, Users, X } from "lucide-react";
import { api, type Connection, type SessionUser } from "./api";
import { ChangePasswordDialog } from "./Auth";
import { Wordmark } from "./components/Wordmark";
import { ThemeToggle } from "./theme";
import { Browser } from "./browser/Browser";
import { TransfersPanel } from "./browser/TransfersPanel";
import { AccessPage } from "./admin/Access";
import { AuditPage } from "./admin/Audit";
import { ConnectionsPage } from "./admin/Connections";
import { UsersPage } from "./admin/Users";
import { Alert, EmptyState, Spinner } from "./components/ui";
import { adminHash, connHash, useRoute, type AdminSection } from "./route";

const adminLinks: { section: AdminSection; label: string; icon: typeof Server }[] = [
  { section: "connections", label: "Connections", icon: Server },
  { section: "users", label: "Users", icon: Users },
  { section: "access", label: "Access", icon: ShieldCheck },
  { section: "audit", label: "Audit log", icon: ScrollText },
];

export function Shell({ user, minPasswordLength, onSignOut }: { user: SessionUser; minPasswordLength: number; onSignOut: () => void }) {
  const route = useRoute();
  const [conns, setConns] = useState<Connection[] | null>(null);
  const [connError, setConnError] = useState<string | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [pwOpen, setPwOpen] = useState(false);

  const reload = useCallback(() => {
    api<Connection[]>("GET", "/api/connections")
      .then((c) => { setConns(c); setConnError(null); })
      .catch((e: Error) => setConnError(e.message));
  }, []);
  useEffect(reload, [reload]);
  useEffect(() => setNavOpen(false), [route]);

  const isAdminRoute = route.kind === "admin";
  useEffect(() => { if (isAdminRoute && !user.isAdmin) window.location.hash = ""; }, [isAdminRoute, user.isAdmin]);

  let main;
  if (route.kind === "conn") {
    if (!conns) main = connError ? <div className="pad"><Alert>{connError}</Alert></div> : <div className="state-panel muted"><Spinner /> Loading…</div>;
    else {
      const conn = conns.find((c) => c.id === route.id);
      main = conn ? <Browser key={conn.id} conn={conn} path={route.path} isAdmin={user.isAdmin} />
        : <EmptyState title="Connection not found">It may have been removed, or you do not have access to it.</EmptyState>;
    }
  } else if (route.kind === "admin" && user.isAdmin) {
    main = route.section === "connections" ? <ConnectionsPage onChanged={reload} />
      : route.section === "users" ? <UsersPage self={user} minPasswordLength={minPasswordLength} />
      : route.section === "access" ? <AccessPage onChanged={reload} />
      : <AuditPage />;
  } else {
    main = (
      <EmptyState title={conns && conns.length ? "Choose a connection" : "No connections yet"}>
        {conns && conns.length ? "Pick a connection from the sidebar to browse its files."
          : user.isAdmin ? "Add a connection under Administration, then grant users access to it." : "Ask an Admin to grant you access to a connection."}
      </EmptyState>
    );
  }

  return (
    <div className={`shell${navOpen ? " nav-open" : ""}`}>
      <header className="topbar">
        <button className="icon-btn" onClick={() => setNavOpen(true)} aria-label="Open navigation"><Menu size={20} /></button>
        <span className="brand"><Wordmark /></span>
      </header>
      <div className="scrim" onClick={() => setNavOpen(false)} />
      <aside className="sidebar" aria-label="Navigation">
        <div className="sidebar-head">
          <a className="brand" href="#/"><Wordmark /></a>
          <button className="icon-btn only-mobile" onClick={() => setNavOpen(false)} aria-label="Close navigation"><X size={18} /></button>
        </div>
        <nav className="nav-scroll">
          <h2 className="nav-title">Connections</h2>
          {connError && <p className="text-bad nav-pad">{connError}</p>}
          {conns?.length === 0 && <p className="muted nav-pad">None available.</p>}
          <ul>
            {conns?.map((c) => (
              <li key={c.id}>
                <a href={connHash(c.id)} data-testid="connection-item" data-name={c.name}
                  className={`nav-link${route.kind === "conn" && route.id === c.id ? " active" : ""}`}
                  aria-current={route.kind === "conn" && route.id === c.id ? "page" : undefined}>
                  <HardDrive size={16} aria-hidden /> <span>{c.name}</span>
                  {c.level === "read-only" && <span className="tag">Read-only</span>}
                </a>
              </li>
            ))}
          </ul>
          {user.isAdmin && (
            <>
              <h2 className="nav-title">Administration</h2>
              <ul>
                {adminLinks.map(({ section, label, icon: Icon }) => (
                  <li key={section}>
                    <a href={adminHash(section)} data-testid={`admin-${section}`}
                      className={`nav-link${route.kind === "admin" && route.section === section ? " active" : ""}`}
                      aria-current={route.kind === "admin" && route.section === section ? "page" : undefined}>
                      <Icon size={16} aria-hidden /> <span>{label}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </>
          )}
        </nav>
        <div className="sidebar-foot">
          <div className="who" title={user.username}>{user.username}{user.isAdmin && <span className="tag">Admin</span>}</div>
          <button className="btn btn-quiet btn-block left" onClick={() => setPwOpen(true)}><KeyRound size={16} /> Change password</button>
          <ThemeToggle withLabel />
          <button className="btn btn-quiet btn-block left" onClick={onSignOut} data-testid="sign-out"><LogOut size={16} /> Sign out</button>
        </div>
      </aside>
      <main className="main">{main}</main>
      <TransfersPanel />
      {pwOpen && <ChangePasswordDialog minLength={minPasswordLength} onClose={() => setPwOpen(false)} />}
    </div>
  );
}
