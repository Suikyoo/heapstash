import { useState } from "react";
import { Plus } from "lucide-react";
import { api, type ManagedUser, type SessionUser } from "../api";
import { ActionDialog, Alert, Badge, Field, PageHeader, Spinner } from "../components/ui";
import { formatDate } from "../format";
import { useAsync } from "../hooks";

function PasswordField({ label, value, onChange, minLength }: { label: string; value: string; onChange: (v: string) => void; minLength: number }) {
  return <Field label={label} hint={`At least ${minLength} characters. The user must change it at next sign-in.`}>{(id) => <input id={id} type="password" value={value} onChange={(e) => onChange(e.target.value)} autoComplete="new-password" minLength={minLength} required />}</Field>;
}

export function UsersPage({ self, minPasswordLength }: { self: SessionUser; minPasswordLength: number }) {
  const list = useAsync(() => api<ManagedUser[]>("GET", "/api/admin/users"), []);
  const [dlg, setDlg] = useState<{ t: "create" } | { t: "reset" | "delete"; u: ManagedUser } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [pw, setPw] = useState("");
  const [admin, setAdmin] = useState(false);

  async function toggle(u: ManagedUser) {
    setError(null);
    try { await api("PATCH", `/api/admin/users/${encodeURIComponent(u.id)}`, { disabled: !u.disabledAt }); list.reload(); }
    catch (e) { setError((e as Error).message); }
  }
  const close = () => { setDlg(null); setName(""); setPw(""); setAdmin(false); };

  return (
    <div className="page">
      <PageHeader title="Users" subtitle="People who can sign in to Heapstash."
        actions={<button className="btn btn-primary" onClick={() => setDlg({ t: "create" })} data-testid="add-user"><Plus size={16} /> Add user</button>} />
      {(list.error || error) && <Alert>{list.error ?? error}</Alert>}
      {list.loading && !list.data && <p className="muted"><Spinner /> Loading…</p>}
      {list.data && (
        <div className="table-wrap"><table className="data">
          <thead><tr><th>Username</th><th>Role</th><th>Status</th><th>Created</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {list.data.map((u) => (
              <tr key={u.id} data-name={u.username}>
                <td><strong>{u.username}</strong>{u.id === self.id && <span className="muted"> (you)</span>}</td>
                <td>{u.isAdmin ? <Badge tone="ok">Admin</Badge> : "User"}</td>
                <td>{u.disabledAt ? <Badge tone="bad">Disabled</Badge> : u.mustChangePassword ? <Badge tone="warn">Must change password</Badge> : <Badge>Active</Badge>}</td>
                <td className="muted">{formatDate(u.createdAt)}</td>
                <td className="actions">
                  <button className="btn btn-sm" onClick={() => setDlg({ t: "reset", u })}>Reset password</button>
                  {u.id !== self.id && <button className="btn btn-sm" onClick={() => void toggle(u)}>{u.disabledAt ? "Enable" : "Disable"}</button>}
                  {u.id !== self.id && <button className="btn btn-sm btn-danger-quiet" onClick={() => setDlg({ t: "delete", u })}>Delete</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {dlg?.t === "create" && (
        <ActionDialog title="Add user" submitLabel="Create user" onClose={close} onDone={list.reload} disabled={!name.trim() || pw.length < minPasswordLength}
          run={async () => { await api("POST", "/api/admin/users", { username: name.trim(), password: pw, isAdmin: admin }); }}>
          <Field label="Username">{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" required data-testid="user-name" />}</Field>
          <PasswordField label="Initial password" value={pw} onChange={setPw} minLength={minPasswordLength} />
          <label className="check"><input type="checkbox" checked={admin} onChange={(e) => setAdmin(e.target.checked)} /> Make this user an Admin</label>
        </ActionDialog>
      )}
      {dlg?.t === "reset" && (
        <ActionDialog title={`Reset password for ${dlg.u.username}`} submitLabel="Reset password" onClose={close} onDone={list.reload} disabled={pw.length < minPasswordLength}
          run={async () => { await api("POST", `/api/admin/users/${encodeURIComponent(dlg.u.id)}/reset-password`, { password: pw }); }}>
          <PasswordField label="New password" value={pw} onChange={setPw} minLength={minPasswordLength} />
        </ActionDialog>
      )}
      {dlg?.t === "delete" && (
        <ActionDialog title="Delete user" submitLabel="Delete user" danger onClose={close} onDone={list.reload}
          run={() => api("DELETE", `/api/admin/users/${encodeURIComponent(dlg.u.id)}`)}>
          <p>Delete “{dlg.u.username}” permanently? Their sessions end immediately and their grants are removed.</p>
        </ActionDialog>
      )}
    </div>
  );
}
