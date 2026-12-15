import { useState } from "react";
import { Pencil, Plus, Trash2, Zap } from "lucide-react";
import { api, type AdminConnection, type TestResult } from "../api";
import { ActionDialog, Alert, Badge, Dialog, EmptyState, Field, PageHeader, Spinner } from "../components/ui";
import { useAsync } from "../hooks";

type FormState = { name: string; host: string; port: string; username: string; rootPath: string; type: "password" | "privateKey"; value: string; passphrase: string };
const blank: FormState = { name: "", host: "", port: "22", username: "", rootPath: "/", type: "privateKey", value: "", passphrase: "" };

function ConnectionForm({ existing, onClose, onSaved }: { existing: AdminConnection | null; onClose: () => void; onSaved: (c: { id: string; name: string }) => void }) {
  const [f, setF] = useState<FormState>(existing
    ? { name: existing.name, host: existing.host, port: String(existing.port), username: existing.username, rootPath: existing.rootPath, type: "privateKey", value: "", passphrase: "" }
    : blank);
  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setF((s) => ({ ...s, [k]: v }));
  const port = Number(f.port);
  const valid = f.name.trim() && f.host.trim() && f.username.trim() && Number.isInteger(port) && port > 0 && port < 65536 && (existing || f.value);
  return (
    <ActionDialog title={existing ? `Edit ${existing.name}` : "Add connection"} submitLabel={existing ? "Save changes" : "Add connection"} wide
      onClose={onClose} disabled={!valid}
      run={async () => {
        const base = { name: f.name.trim(), host: f.host.trim(), port, username: f.username.trim(), rootPath: f.rootPath.trim() || "/" };
        const credential = f.value ? { type: f.type, value: f.value, ...(f.type === "privateKey" && f.passphrase ? { passphrase: f.passphrase } : {}) } : undefined;
        if (existing) {
          await api("PATCH", `/api/connections/${encodeURIComponent(existing.id)}`, { ...base, ...(credential ? { credential } : {}) });
          onSaved({ id: existing.id, name: base.name });
        } else {
          const created = await api<{ id: string; name: string }>("POST", "/api/connections", { ...base, credential });
          onSaved({ id: created.id, name: created.name });
        }
      }}>
      <div className="grid2">
        <Field label="Name">{(id) => <input id={id} value={f.name} onChange={(e) => set("name", e.target.value)} required data-testid="conn-name" />}</Field>
        <Field label="Host">{(id) => <input id={id} value={f.host} onChange={(e) => set("host", e.target.value)} required autoComplete="off" data-testid="conn-host" />}</Field>
        <Field label="Port">{(id) => <input id={id} type="number" min={1} max={65535} value={f.port} onChange={(e) => set("port", e.target.value)} required data-testid="conn-port" />}</Field>
        <Field label="Username">{(id) => <input id={id} value={f.username} onChange={(e) => set("username", e.target.value)} required autoComplete="off" data-testid="conn-username" />}</Field>
      </div>
      <Field label="Root path" hint="Users cannot browse outside this folder on the server.">{(id) => <input id={id} value={f.rootPath} onChange={(e) => set("rootPath", e.target.value)} data-testid="conn-root" />}</Field>
      {existing && <Alert tone="warning">Changing the host or port clears the pinned host key. You will need to trust the new key.</Alert>}
      <fieldset>
        <legend>Credential</legend>
        <Field label="Type">{(id) => (
          <select id={id} value={f.type} onChange={(e) => set("type", e.target.value as FormState["type"])} data-testid="conn-cred-type">
            <option value="privateKey">Private key</option>
            <option value="password">Password</option>
          </select>
        )}</Field>
        <Field label={f.type === "privateKey" ? "Private key" : "Password"} hint={existing ? "Leave blank to keep the current credential. Saved credentials are never shown." : "Stored encrypted and never shown again."}>
          {(id) => f.type === "privateKey"
            ? <textarea id={id} rows={5} value={f.value} onChange={(e) => set("value", e.target.value)} autoComplete="off" spellCheck={false} className="mono" data-testid="conn-cred-value" />
            : <input id={id} type="password" value={f.value} onChange={(e) => set("value", e.target.value)} autoComplete="new-password" data-testid="conn-cred-value" />}
        </Field>
        {f.type === "privateKey" && (
          <Field label="Passphrase (optional)">{(id) => <input id={id} type="password" value={f.passphrase} onChange={(e) => set("passphrase", e.target.value)} autoComplete="new-password" />}</Field>
        )}
      </fieldset>
    </ActionDialog>
  );
}

function TestDialog({ conn, onClose, onTrusted }: { conn: { id: string; name: string }; onClose: () => void; onTrusted: () => void }) {
  const [tick, setTick] = useState(0);
  const test = useAsync(() => api<TestResult>("POST", `/api/connections/${encodeURIComponent(conn.id)}/test`), [conn.id, tick]);
  const r = test.data;
  const needsTrust = !!r && (r.hostKeyStatus === "unconfirmed" || r.hostKeyStatus === "changed") && !!r.fingerprint;
  const changed = r?.hostKeyStatus === "changed";

  if (needsTrust && r) {
    return (
      <ActionDialog title={`Trust host key for ${conn.name}`} submitLabel="Trust this host key" danger={changed} wide submitTestId="trust-host-key" onClose={onClose}
        onDone={() => { onTrusted(); }}
        run={async () => { await api("POST", `/api/connections/${encodeURIComponent(conn.id)}/confirm-host-key`, { fingerprint: r.fingerprint }); }}>
        {changed
          ? <Alert tone="error"><strong>The server identity has changed.</strong> This can mean the server was rebuilt, or that someone is intercepting the connection. Only continue if you expected this change.</Alert>
          : <Alert tone="warning">This server has not been trusted yet. Compare the fingerprint with the one reported by the server’s administrator before trusting it.</Alert>}
        <p className="label-sm">Fingerprint offered by the server</p>
        <code className="fingerprint" data-testid="host-fingerprint">{r.fingerprint}</code>
        {changed && r.pinnedFingerprint && (<><p className="label-sm">Previously trusted fingerprint</p><code className="fingerprint">{r.pinnedFingerprint}</code></>)}
      </ActionDialog>
    );
  }

  return (
    <Dialog title={`Test ${conn.name}`} onClose={onClose}
      footer={<><button className="btn" onClick={() => setTick((t) => t + 1)} disabled={test.loading}>Test again</button><button className="btn btn-primary" onClick={onClose}>Close</button></>}>
      {test.loading && <p className="muted"><Spinner /> Connecting…</p>}
      {test.error && <Alert>{test.error}</Alert>}
      {r && r.connected && r.hostKeyStatus === "trusted" && <Alert tone="info">Connected. The host key matches the trusted key.</Alert>}
      {r && r.connected && r.hostKeyStatus !== "trusted" && <Alert tone="warning">Connected, but the host key is not trusted yet.</Alert>}
      {r && !r.connected && <Alert>{r.message ?? "Could not connect."}{r.code ? ` (${r.code})` : ""}</Alert>}
      {r?.fingerprint && <><p className="label-sm">Server fingerprint</p><code className="fingerprint">{r.fingerprint}</code></>}
    </Dialog>
  );
}

export function ConnectionsPage({ onChanged }: { onChanged: () => void }) {
  const list = useAsync(() => api<AdminConnection[]>("GET", "/api/admin/connections"), []);
  const [form, setForm] = useState<{ existing: AdminConnection | null } | null>(null);
  const [testing, setTesting] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState<AdminConnection | null>(null);
  const refresh = () => { list.reload(); onChanged(); };

  return (
    <div className="page">
      <PageHeader title="Connections" subtitle="SFTP servers that users can browse."
        actions={<button className="btn btn-primary" onClick={() => setForm({ existing: null })} data-testid="add-connection"><Plus size={16} /> Add connection</button>} />
      {list.error && <Alert>{list.error}</Alert>}
      {list.loading && !list.data && <p className="muted"><Spinner /> Loading…</p>}
      {list.data?.length === 0 && <EmptyState title="No connections">Add a connection to give users somewhere to browse.</EmptyState>}
      {list.data && list.data.length > 0 && (
        <div className="table-wrap"><table className="data">
          <thead><tr><th>Name</th><th>Server</th><th>Root path</th><th>Host key</th><th><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {list.data.map((c) => (
              <tr key={c.id} data-testid="admin-connection-row" data-name={c.name}>
                <td><strong>{c.name}</strong></td>
                <td>{c.username}@{c.host}:{c.port}</td>
                <td className="mono">{c.rootPath}</td>
                <td>{c.hostKeyFingerprint ? <Badge tone="ok">Trusted</Badge> : <Badge tone="warn">Needs host key confirmation</Badge>}
                  {c.hostKeyFingerprint && <div className="muted mono small" title={c.hostKeyFingerprint}>{c.hostKeyFingerprint}</div>}</td>
                <td className="actions">
                  <button className="btn btn-sm" onClick={() => setTesting(c)}><Zap size={14} /> Test</button>
                  <button className="btn btn-sm" onClick={() => setForm({ existing: c })} aria-label={`Edit ${c.name}`}><Pencil size={14} /> Edit</button>
                  <button className="btn btn-sm btn-danger-quiet" onClick={() => setDeleting(c)} aria-label={`Delete ${c.name}`}><Trash2 size={14} /></button>
                </td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {form && <ConnectionForm existing={form.existing} onClose={() => setForm(null)} onSaved={(c) => { refresh(); setTesting(c); }} />}
      {testing && <TestDialog conn={testing} onClose={() => setTesting(null)} onTrusted={refresh} />}
      {deleting && (
        <ActionDialog title="Delete connection" submitLabel="Delete connection" danger onClose={() => setDeleting(null)} onDone={refresh}
          run={() => api("DELETE", `/api/connections/${encodeURIComponent(deleting.id)}`)}>
          <p>Delete “{deleting.name}”? Users lose access to it and its grants are removed. Files on the server are not touched.</p>
        </ActionDialog>
      )}
    </div>
  );
}

