import { useState, type FormEvent } from "react";
import { api, q, type AdminConnection, type AuditEntry } from "../api";
import { Alert, Badge, EmptyState, Field, PageHeader, Spinner } from "../components/ui";
import { formatDate } from "../format";
import { useAsync } from "../hooks";

type Result = { total: number; offset: number; limit: number; entries: AuditEntry[] };
type Filters = { username: string; connectionId: string; action: string; result: string; from: string; to: string };
const empty: Filters = { username: "", connectionId: "", action: "", result: "", from: "", to: "" };
const LIMIT = 50;

export function AuditPage() {
  const [draft, setDraft] = useState<Filters>(empty);
  const [applied, setApplied] = useState<Filters>(empty);
  const [offset, setOffset] = useState(0);
  const conns = useAsync(() => api<AdminConnection[]>("GET", "/api/admin/connections"), []);
  const res = useAsync((signal) => api<Result>("GET", "/api/admin/audit" + q({
    username: applied.username.trim(), connectionId: applied.connectionId, action: applied.action.trim(), result: applied.result,
    from: applied.from ? new Date(`${applied.from}T00:00:00`).toISOString() : "",
    to: applied.to ? new Date(`${applied.to}T23:59:59.999`).toISOString() : "",
    limit: LIMIT, offset,
  }), undefined, { signal }), [applied, offset]);
  const set = (k: keyof Filters, v: string) => setDraft((d) => ({ ...d, [k]: v }));
  const apply = (e: FormEvent) => { e.preventDefault(); setOffset(0); setApplied(draft); };
  const reset = () => { setDraft(empty); setApplied(empty); setOffset(0); };
  const d = res.data;
  const tone = (r: string) => (r === "success" ? "ok" : r === "denied" ? "warn" : "bad");

  return (
    <div className="page">
      <PageHeader title="Audit log" subtitle="Who did what, and when." />
      <form className="filters" onSubmit={apply}>
        <Field label="User">{(id) => <input id={id} value={draft.username} onChange={(e) => set("username", e.target.value)} autoComplete="off" />}</Field>
        <Field label="Connection">{(id) => (
          <select id={id} value={draft.connectionId} onChange={(e) => set("connectionId", e.target.value)}>
            <option value="">All connections</option>
            {conns.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}</Field>
        <Field label="Action" hint="Prefix, e.g. connection or file.">{(id) => <input id={id} value={draft.action} onChange={(e) => set("action", e.target.value)} autoComplete="off" />}</Field>
        <Field label="Result">{(id) => (
          <select id={id} value={draft.result} onChange={(e) => set("result", e.target.value)}>
            <option value="">Any result</option><option value="success">Success</option><option value="failed">Failed</option><option value="denied">Denied</option>
          </select>
        )}</Field>
        <Field label="From">{(id) => <input id={id} type="date" value={draft.from} onChange={(e) => set("from", e.target.value)} />}</Field>
        <Field label="To">{(id) => <input id={id} type="date" value={draft.to} onChange={(e) => set("to", e.target.value)} />}</Field>
        <div className="filter-actions"><button className="btn btn-primary" type="submit">Apply filters</button><button className="btn btn-quiet" type="button" onClick={reset}>Clear filters</button></div>
      </form>
      {res.error && <Alert>{res.error}</Alert>}
      {res.loading && !d && <p className="muted"><Spinner /> Loading…</p>}
      {d && d.entries.length === 0 && <EmptyState title="No matching entries">Try widening the filters.</EmptyState>}
      {d && d.entries.length > 0 && (
        <>
          <div className="table-wrap"><table className="data audit">
            <thead><tr><th>Time</th><th>User</th><th>Connection</th><th>Action</th><th>Path</th><th>Result</th><th>IP</th></tr></thead>
            <tbody>
              {d.entries.map((e) => (
                <tr key={e.id}>
                  <td className="nowrap">{formatDate(e.createdAt)}</td>
                  <td>{e.username ?? "—"}</td>
                  <td>{e.connectionName ?? "—"}</td>
                  <td className="mono">{e.action}</td>
                  <td className="mono wrap">{e.path ?? ""}{e.destPath ? ` → ${e.destPath}` : ""}{e.detail && <div className="muted">{e.detail}</div>}</td>
                  <td><Badge tone={tone(e.result)}>{e.result}</Badge></td>
                  <td className="muted">{e.ip ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
          <div className="pager">
            <span className="muted">{d.offset + 1}–{d.offset + d.entries.length} of {d.total}</span>
            <button className="btn" disabled={offset === 0 || res.loading} onClick={() => setOffset(Math.max(0, offset - LIMIT))}>Previous</button>
            <button className="btn" disabled={offset + LIMIT >= d.total || res.loading} onClick={() => setOffset(offset + LIMIT)}>Next</button>
          </div>
        </>
      )}
    </div>
  );
}
