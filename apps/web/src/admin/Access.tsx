import { useState } from "react";
import { api } from "../api";
import { Alert, EmptyState, PageHeader, Spinner } from "../components/ui";
import { useAsync } from "../hooks";

type Lvl = "none" | "read-only" | "read-write";
type Data = {
  users: { id: string; username: string; disabledAt: string | null }[];
  connections: { id: string; name: string }[];
  grants: { userId: string; connectionId: string; level: Lvl }[];
};

export function AccessPage({ onChanged }: { onChanged: () => void }) {
  const state = useAsync(() => api<Data>("GET", "/api/admin/grants"), []);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const data = state.data;
  const levelOf = (u: string, c: string): Lvl => data?.grants.find((g) => g.userId === u && g.connectionId === c)?.level ?? "none";

  async function change(userId: string, connectionId: string, level: Lvl) {
    if (!data) return;
    setError(null); setSaving(`${userId}:${connectionId}`);
    try {
      await api("PUT", `/api/connections/${encodeURIComponent(connectionId)}/grants/${encodeURIComponent(userId)}`, { level });
      state.setData({ ...data, grants: [...data.grants.filter((g) => !(g.userId === userId && g.connectionId === connectionId)), ...(level === "none" ? [] : [{ userId, connectionId, level }])] });
      onChanged();
    } catch (e) { setError((e as Error).message); }
    finally { setSaving(null); }
  }

  return (
    <div className="page">
      <PageHeader title="Access" subtitle="Choose what each user can do on each connection. Changes apply on their next request." />
      {(state.error || error) && <Alert>{state.error ?? error}</Alert>}
      {state.loading && !data && <p className="muted"><Spinner /> Loading…</p>}
      {data && (data.users.length === 0 || data.connections.length === 0) && <EmptyState title="Nothing to grant yet">You need at least one user and one connection.</EmptyState>}
      {data && data.users.length > 0 && data.connections.length > 0 && (
        <div className="table-wrap"><table className="data matrix">
          <thead><tr><th>User</th>{data.connections.map((c) => <th key={c.id}>{c.name}</th>)}</tr></thead>
          <tbody>
            {data.users.map((u) => (
              <tr key={u.id}>
                <th scope="row">{u.username}{u.disabledAt && <span className="muted"> (disabled)</span>}</th>
                {data.connections.map((c) => (
                  <td key={c.id}>
                    <select aria-label={`Access for ${u.username} on ${c.name}`} value={levelOf(u.id, c.id)} disabled={saving === `${u.id}:${c.id}`}
                      onChange={(e) => void change(u.id, c.id, e.target.value as Lvl)} data-testid="grant-select">
                      <option value="none">No access</option>
                      <option value="read-only">Read-only</option>
                      <option value="read-write">Read-write</option>
                    </select>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </div>
  );
}
