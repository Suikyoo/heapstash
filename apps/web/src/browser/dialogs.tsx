import { useEffect, useMemo, useState } from "react";
import { ChevronRight, Download, Folder } from "lucide-react";
import { api, apiUrl, connUrl, errorMessage, joinPath, parentPath, q, type Connection, type Entry, type Listing } from "../api";
import { ActionDialog, Alert, Dialog, Field, Spinner } from "../components/ui";
import { extOf, formatSize } from "../format";
import { useAsync } from "../hooks";

export function NewFolderDialog({ conn, path, onClose, onDone }: { conn: Connection; path: string; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState("");
  return (
    <ActionDialog title="New folder" submitLabel="Create folder" onClose={onClose} onDone={onDone} disabled={!name.trim()}
      run={() => api("POST", connUrl(conn.id, "/folders"), { path, name: name.trim() })}>
      <Field label="Folder name">{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" data-testid="folder-name-input" />}</Field>
    </ActionDialog>
  );
}

export function RenameDialog({ conn, path, entry, onClose, onDone }: { conn: Connection; path: string; entry: Entry; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(entry.name);
  return (
    <ActionDialog title={`Rename “${entry.name}”`} submitLabel="Rename" onClose={onClose} onDone={onDone} disabled={!name.trim() || name === entry.name}
      run={async () => { await api("POST", connUrl(conn.id, "/entries/rename"), { path: joinPath(path, entry.name), newName: name.trim() }); }}>
      <Field label="New name">{(id) => <input id={id} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" data-autofocus onFocus={(e) => {
        const dot = entry.kind === "file" ? entry.name.lastIndexOf(".") : -1;
        e.currentTarget.setSelectionRange(0, dot > 0 ? dot : entry.name.length);
      }} />}</Field>
    </ActionDialog>
  );
}

type Info = { name: string; kind: string; size: number | null; descendants: number };

export function DeleteDialog({ conn, path, entries, onClose, onDone }: { conn: Connection; path: string; entries: Entry[]; onClose: () => void; onDone: () => void }) {
  const info = useAsync(
    (signal) => Promise.all(entries.map((e) => api<Info>("GET", connUrl(conn.id, "/entries/info") + q({ path: joinPath(path, e.name) }), undefined, { signal }))),
    [],
  );
  const descendants = (info.data ?? []).reduce((n, i) => n + (i.descendants || 0), 0);
  let message: string;
  if (entries.length === 1) {
    const e = entries[0];
    message = e.kind === "folder" && info.data ? `Delete “${e.name}” and its ${descendants} item${descendants === 1 ? "" : "s"} permanently?` : `Delete “${e.name}” permanently?`;
  } else {
    message = `Delete ${entries.length} entries${descendants ? ` and the ${descendants} item${descendants === 1 ? "" : "s"} inside them` : ""} permanently?`;
  }
  return (
    <ActionDialog title="Delete permanently" submitLabel="Delete" danger submitTestId="confirm-delete-button" onClose={onClose} onDone={onDone}
      disabled={info.loading}
      run={async () => { await api("POST", connUrl(conn.id, "/entries/delete"), { paths: entries.map((e) => joinPath(path, e.name)) }); }}>
      {info.error && <Alert tone="warning">Could not count the contents: {info.error}</Alert>}
      <p data-testid="delete-message">{info.loading ? <><Spinner /> Counting items…</> : message}</p>
      <p className="muted">This cannot be undone. There is no trash.</p>
    </ActionDialog>
  );
}

export function MoveDialog({ conn, startPath, currentPath, moving, onClose, onDone }: {
  conn: Connection; startPath: string; currentPath: string; moving: Entry[]; onClose: () => void; onDone: () => void;
}) {
  const [dest, setDest] = useState(startPath);
  const movingPaths = useMemo(() => moving.filter((e) => e.kind === "folder").map((e) => joinPath(currentPath, e.name)), [moving, currentPath]);
  const list = useAsync(
    (signal) => api<Listing>("GET", connUrl(conn.id, "/entries") + q({ path: dest, sort: "name", order: "asc", limit: 500 }), undefined, { signal }),
    [dest],
  );
  const folders = (list.data?.entries ?? []).filter((e) => e.kind === "folder");
  const invalid = dest === currentPath || movingPaths.some((p) => dest === p || dest.startsWith(p + "/"));
  const crumbs = dest ? dest.split("/") : [];
  return (
    <ActionDialog title={`Move ${moving.length === 1 ? `“${moving[0].name}”` : `${moving.length} entries`}`} submitLabel="Move here" onClose={onClose} onDone={onDone} disabled={invalid} wide
      run={async () => { await api("POST", connUrl(conn.id, "/entries/move"), { paths: moving.map((e) => joinPath(currentPath, e.name)), destination: dest }); }}>
      <nav className="crumbs" aria-label="Destination">
        <button type="button" className="crumb" onClick={() => setDest("")}>{conn.name}</button>
        {crumbs.map((c, i) => (
          <span key={i} className="crumb-wrap"><ChevronRight size={14} aria-hidden />
            <button type="button" className="crumb" onClick={() => setDest(crumbs.slice(0, i + 1).join("/"))}>{c}</button>
          </span>
        ))}
      </nav>
      <div className="picker" aria-label="Folders">
        {dest !== "" && <button type="button" className="picker-row" onClick={() => setDest(parentPath(dest))}><Folder size={16} /> ..</button>}
        {list.loading && <p className="muted pad"><Spinner /> Loading folders…</p>}
        {list.error && <Alert>{list.error}</Alert>}
        {!list.loading && !list.error && folders.length === 0 && <p className="muted pad">No folders here.</p>}
        {folders.map((f) => {
          const p = joinPath(dest, f.name);
          const blocked = movingPaths.includes(p);
          return <button type="button" key={f.name} className="picker-row" disabled={blocked} onClick={() => setDest(p)}><Folder size={16} /> {f.name}</button>;
        })}
      </div>
      <p className="muted">Destination: /{dest}{invalid ? " (not a valid destination)" : ""}</p>
    </ActionDialog>
  );
}

const IMAGE = ["png", "jpg", "jpeg", "gif", "webp", "svg"];
const TEXT = ["txt", "md", "markdown", "json", "js", "mjs", "cjs", "ts", "tsx", "jsx", "css", "scss", "html", "htm", "xml", "yml", "yaml", "toml", "ini", "conf", "cfg", "log", "csv", "tsv", "sh", "bash", "py", "rb", "go", "rs", "java", "c", "h", "cpp", "hpp", "cs", "php", "sql", "env", "properties", "gitignore", "dockerfile"];
export const PREVIEW_MAX = 5 * 1024 * 1024;

export function previewKind(e: Entry): "image" | "pdf" | "text" | null {
  if (e.kind !== "file") return null;
  const ext = extOf(e.name);
  if (IMAGE.includes(ext)) return "image";
  if (ext === "pdf") return "pdf";
  if (TEXT.includes(ext)) return "text";
  return null;
}

export function PreviewDialog({ conn, path, entry, onClose, onDownload }: { conn: Connection; path: string; entry: Entry; onClose: () => void; onDownload: () => void }) {
  const kind = previewKind(entry);
  const tooBig = (entry.size ?? 0) > PREVIEW_MAX;
  const url = apiUrl(connUrl(conn.id, "/preview") + q({ path: joinPath(path, entry.name) }));
  const [problem, setProblem] = useState<string | null>(
    !kind ? "This file type can’t be previewed." : tooBig ? `This file is larger than ${formatSize(PREVIEW_MAX)} and can’t be previewed.` : null,
  );
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    if (kind !== "text" || problem) return;
    const ac = new AbortController();
    fetch(url, { credentials: "same-origin", signal: ac.signal })
      .then(async (r) => {
        if (!r.ok) {
          let msg = "This file can’t be previewed.";
          try { msg = (await r.json()).message ?? msg; } catch { /* ignore */ }
          setProblem(msg);
        } else setText(await r.text());
      })
      .catch((e) => { if (e.name !== "AbortError") setProblem(errorMessage(e)); });
    return () => ac.abort();
  }, [kind, problem, url]);

  return (
    <Dialog title={entry.name} onClose={onClose} wide
      footer={<><button type="button" className="btn" onClick={onDownload}><Download size={16} /> Download</button><button type="button" className="btn btn-primary" onClick={onClose}>Close</button></>}>
      {problem ? <Alert tone="info">{problem} Download it instead.</Alert> : (
        <div className="preview" data-testid="preview">
          {kind === "image" && <img src={url} alt={entry.name} onError={() => setProblem("This image can’t be previewed.")} />}
          {kind === "pdf" && <iframe src={url} title={`Preview of ${entry.name}`} />}
          {kind === "text" && (text === null ? <p className="muted"><Spinner /> Loading…</p> : <pre>{text}</pre>)}
        </div>
      )}
    </Dialog>
  );
}
