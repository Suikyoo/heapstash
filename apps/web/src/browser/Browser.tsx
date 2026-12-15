import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from "react";
import {
  ArrowDown, ArrowUp, ChevronRight, Download, Eye, File, FileArchive, Folder, FolderInput, FolderOpen, FolderPlus, Link2,
  MoreHorizontal, Pencil, RefreshCw, Trash2, Upload, X,
} from "lucide-react";
import { ApiError, api, connUrl, errorMessage, joinPath, q, toApiError, type Connection, type Entry, type Listing } from "../api";
import { Alert, EmptyState, Spinner } from "../components/ui";
import { ContextMenu, type MenuItem } from "../components/ContextMenu";
import { formatDate, formatSize } from "../format";
import { adminHash, connHash, navigate } from "../route";
import { DeleteDialog, MoveDialog, NewFolderDialog, PreviewDialog, RenameDialog, previewKind } from "./dialogs";
import { enqueueUploads, onUploadFinished } from "./uploads";

const PAGE = 50;
type SortKey = "name" | "size" | "modified";
type Dlg =
  | { t: "folder" } | { t: "rename"; entry: Entry } | { t: "delete"; entries: Entry[] }
  | { t: "move"; entries: Entry[] } | { t: "preview"; entry: Entry };

function triggerDownload(url: string) {
  const a = document.createElement("a");
  a.href = url; a.download = ""; a.rel = "noopener";
  document.body.appendChild(a); a.click(); a.remove();
}

function describeError(e: ApiError, isAdmin: boolean): string {
  if (e.code === "HOST_KEY_UNCONFIRMED" || e.code === "HOST_KEY_CHANGED") {
    return isAdmin
      ? `${e.message} Confirm the host key under Administration, Connections.`
      : "This connection’s server identity has not been confirmed. Ask an Admin to confirm the host key.";
  }
  if (e.code === "NO_GRANT") return "You no longer have access to this connection.";
  if (e.code === "ENTRY_NOT_FOUND") return "This folder no longer exists.";
  return e.message;
}

export function Browser({ conn, path, isAdmin }: { conn: Connection; path: string; isAdmin: boolean }) {
  const canWrite = conn.level === "read-write";
  const [sort, setSort] = useState<SortKey>("name");
  const [order, setOrder] = useState<"asc" | "desc">("asc");
  const [items, setItems] = useState<Entry[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [anchor, setAnchor] = useState<number>(0);
  const [focusIdx, setFocusIdx] = useState(0);
  const [menu, setMenu] = useState<{ x: number; y: number; targets: Entry[] } | null>(null);
  const [dlg, setDlg] = useState<Dlg | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [fileDrag, setFileDrag] = useState(false);
  const reqId = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<(HTMLTableRowElement | null)[]>([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;

  const load = useCallback(async (offset: number, keep = false) => {
    const id = ++reqId.current;
    if (offset === 0) { setLoading(true); if (!keep) setItems([]); } else setLoadingMore(true);
    setError(null);
    try {
      const r = await api<Listing>("GET", connUrl(conn.id, "/entries") + q({ path, sort, order, offset, limit: PAGE }));
      if (id !== reqId.current) return;
      setItems((prev) => (offset === 0 ? r.entries : [...prev, ...r.entries]));
      setTotal(r.total);
    } catch (e) {
      if (id !== reqId.current) return;
      setError(e instanceof ApiError ? e : new ApiError(0, "ERROR", errorMessage(e)));
    } finally {
      if (id === reqId.current) { setLoading(false); setLoadingMore(false); }
    }
  }, [conn.id, path, sort, order]);

  useEffect(() => { setSelected(new Set()); setFocusIdx(0); setAnchor(0); setNotice(null); void load(0); }, [load]);
  useEffect(() => { document.title = `${path.split("/").pop() || conn.name} · Heapstash`; }, [path, conn.name]);

  const refresh = useCallback(() => { setSelected(new Set()); void load(0, true); }, [load]);

  useEffect(() => onUploadFinished((job) => { if (job.connectionId === conn.id && job.folder === path) refresh(); }), [conn.id, path, refresh]);

  // Window-level drag and drop of files from the desktop.
  useEffect(() => {
    if (!canWrite) return;
    let depth = 0;
    const hasFiles = (e: globalThis.DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    const enter = (e: globalThis.DragEvent) => { if (hasFiles(e)) { depth++; setFileDrag(true); } };
    const over = (e: globalThis.DragEvent) => { if (hasFiles(e)) e.preventDefault(); };
    const leave = (e: globalThis.DragEvent) => { if (hasFiles(e) && --depth <= 0) { depth = 0; setFileDrag(false); } };
    const drop = (e: globalThis.DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault(); depth = 0; setFileDrag(false);
      const files: File[] = [];
      const list = e.dataTransfer?.items;
      if (list && list.length) {
        for (const it of Array.from(list)) {
          if (it.kind !== "file") continue;
          const entry = (it as DataTransferItem & { webkitGetAsEntry?: () => { isFile: boolean } | null }).webkitGetAsEntry?.();
          if (entry && !entry.isFile) continue;
          const f = it.getAsFile();
          if (f) files.push(f);
        }
      } else files.push(...Array.from(e.dataTransfer?.files ?? []));
      if (files.length) enqueueUploads(conn.id, conn.name, path, files);
      else setNotice("Folders can’t be uploaded yet. Drop files instead.");
    };
    window.addEventListener("dragenter", enter); window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave); window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter); window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave); window.removeEventListener("drop", drop);
    };
  }, [canWrite, conn.id, conn.name, path]);

  const selectedEntries = useMemo(() => items.filter((e) => selected.has(e.name)), [items, selected]);
  const open = (e: Entry) => {
    if (e.kind === "folder") navigate(connHash(conn.id, joinPath(path, e.name)));
    else if (e.kind === "file") { if (previewKind(e)) setDlg({ t: "preview", entry: e }); else download(e); }
  };
  const download = (e: Entry) => triggerDownload(connUrl(conn.id, "/download") + q({ path: joinPath(path, e.name) }));
  const downloadZip = async (e: Entry) => {
    const url = connUrl(conn.id, "/zip") + q({ path: joinPath(path, e.name) });
    const ac = new AbortController();
    try {
      const r = await fetch(url, { credentials: "same-origin", signal: ac.signal });
      if (r.status !== 200) throw await toApiError(r);
      ac.abort();
    } catch (err) {
      if ((err as Error).name !== "AbortError") { setNotice(errorMessage(err)); return; }
    }
    triggerDownload(url);
  };

  async function moveNames(names: string[], dest: string) {
    try {
      await api("POST", connUrl(conn.id, "/entries/move"), { paths: names.map((n) => joinPath(path, n)), destination: dest });
      refresh();
    } catch (err) { setNotice(errorMessage(err)); }
  }

  function selectRow(i: number, ev: MouseEvent | KeyboardEvent) {
    const name = items[i].name;
    setFocusIdx(i);
    if (ev.shiftKey) {
      const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)];
      setSelected(new Set(items.slice(a, b + 1).map((e) => e.name)));
    } else if (ev.ctrlKey || ev.metaKey) {
      setSelected((s) => { const n = new Set(s); if (n.has(name)) n.delete(name); else n.add(name); return n; });
      setAnchor(i);
    } else { setSelected(new Set([name])); setAnchor(i); }
  }

  function openMenu(x: number, y: number, entry: Entry) {
    let targets = selectedEntries;
    if (!selected.has(entry.name)) { targets = [entry]; setSelected(new Set([entry.name])); }
    setMenu({ x, y, targets });
  }

  function menuItems(targets: Entry[]): MenuItem[] {
    const one = targets.length === 1 ? targets[0] : null;
    const previewable = !!one && !!previewKind(one);
    return [
      { label: "Open", icon: <FolderOpen size={16} />, hidden: !one || one.kind === "link", onSelect: () => one && open(one) },
      { label: "Preview", icon: <Eye size={16} />, hidden: !previewable, onSelect: () => one && setDlg({ t: "preview", entry: one }) },
      { label: "Download", icon: <Download size={16} />, hidden: !one || one.kind !== "file", onSelect: () => one && download(one) },
      { label: "Download as zip", icon: <FileArchive size={16} />, hidden: !one || one.kind !== "folder", onSelect: () => one && void downloadZip(one) },
      "separator",
      { label: "Rename", icon: <Pencil size={16} />, hidden: !canWrite || !one, onSelect: () => one && setDlg({ t: "rename", entry: one }) },
      { label: "Move to…", icon: <FolderInput size={16} />, hidden: !canWrite, onSelect: () => setDlg({ t: "move", entries: targets }) },
      { label: targets.length > 1 ? `Delete ${targets.length} entries` : "Delete", icon: <Trash2 size={16} />, danger: true, hidden: !canWrite, onSelect: () => setDlg({ t: "delete", entries: targets }) },
    ];
  }

  function focusRow(i: number) { setFocusIdx(i); requestAnimationFrame(() => rowRefs.current[i]?.focus()); }
  function onKeyDown(e: KeyboardEvent) {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA" || dlg || menu) return;
    if (e.key === "Delete" && canWrite && selectedEntries.length) { e.preventDefault(); setDlg({ t: "delete", entries: selectedEntries }); }
    else if (e.key === "a" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); setSelected(new Set(items.map((x) => x.name))); }
    else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && items.length && tag === "TR") {
      e.preventDefault();
      const i = Math.max(0, Math.min(items.length - 1, focusIdx + (e.key === "ArrowDown" ? 1 : -1)));
      selectRow(i, e); focusRow(i);
    } else if (e.key === "Enter" && tag === "TR" && selectedEntries.length === 1) { e.preventDefault(); open(selectedEntries[0]); }
    else if (e.key === "Escape") setSelected(new Set());
  }

  function toggleSort(k: SortKey) {
    if (k === sort) setOrder(order === "asc" ? "desc" : "asc"); else { setSort(k); setOrder("asc"); }
  }
  const sortIcon = (k: SortKey) => sort === k ? (order === "asc" ? <ArrowUp size={14} aria-hidden /> : <ArrowDown size={14} aria-hidden />) : null;
  const ariaSort = (k: SortKey) => (sort === k ? (order === "asc" ? "ascending" : "descending") : "none");

  const segments = path ? path.split("/") : [];
  const readDrag = (e: DragEvent): string[] | null => {
    const raw = e.dataTransfer.getData("application/x-heapstash-entries");
    try { return raw ? (JSON.parse(raw) as string[]) : null; } catch { return null; }
  };
  const hasInternalDrag = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("application/x-heapstash-entries");

  return (
    <section className="browser" onKeyDown={onKeyDown} aria-label={`Files in ${conn.name}`}>
      <div className="browser-head">
        <nav className="crumbs" aria-label="Breadcrumb">
          {[conn.name, ...segments].map((label, i) => {
            const target = segments.slice(0, i).join("/");
            const last = i === segments.length;
            return (
              <span className="crumb-wrap" key={i}>
                {i > 0 && <ChevronRight size={14} aria-hidden />}
                {last ? <span className="crumb current" aria-current="page">{label}</span> : (
                  <a href={connHash(conn.id, target)} className={`crumb${dropTarget === `crumb:${target}` ? " drop" : ""}`}
                    onDragOver={(e) => { if (canWrite && hasInternalDrag(e)) { e.preventDefault(); setDropTarget(`crumb:${target}`); } }}
                    onDragLeave={() => setDropTarget(null)}
                    onDrop={(e) => { const names = readDrag(e); setDropTarget(null); if (names) { e.preventDefault(); void moveNames(names, target); } }}>
                    {label}
                  </a>
                )}
              </span>
            );
          })}
        </nav>
        <div className="toolbar">
          {selected.size > 0 && (
            <>
              <span className="muted">{selected.size} selected</span>
              {canWrite && <button className="btn" onClick={() => setDlg({ t: "move", entries: selectedEntries })}><FolderInput size={16} /> Move</button>}
              {canWrite && <button className="btn btn-danger-quiet" data-testid="delete-selected-button" onClick={() => setDlg({ t: "delete", entries: selectedEntries })}><Trash2 size={16} /> Delete</button>}
              <button className="icon-btn" onClick={() => setSelected(new Set())} aria-label="Clear selection"><X size={16} /></button>
            </>
          )}
          {canWrite && (
            <>
              <button className="btn" data-testid="new-folder-button" onClick={() => setDlg({ t: "folder" })}><FolderPlus size={16} /> New folder</button>
              <button className="btn btn-primary" data-testid="upload-button" onClick={() => fileInput.current?.click()}><Upload size={16} /> Upload files</button>
              <input ref={fileInput} type="file" multiple hidden data-testid="upload-input" aria-label="Choose files to upload"
                onChange={(e) => { const f = Array.from(e.target.files ?? []); if (f.length) enqueueUploads(conn.id, conn.name, path, f); e.target.value = ""; }} />
            </>
          )}
          <button className="icon-btn" onClick={refresh} aria-label="Refresh" title="Refresh" data-testid="refresh-button"><RefreshCw size={16} className={loading ? "spin" : ""} /></button>
        </div>
      </div>

      {!canWrite && <p className="readonly-note muted">You have read-only access to this connection.</p>}
      {notice && <div className="notice"><Alert>{notice}</Alert><button className="icon-btn" onClick={() => setNotice(null)} aria-label="Dismiss message"><X size={16} /></button></div>}

      {error ? (
        <div className="state-panel">
          <Alert>{describeError(error, isAdmin)}</Alert>
          <div className="row">
            {(error.status === 502 || error.status === 0 || error.code === "ERROR") && <button className="btn" onClick={() => void load(0)}>Retry</button>}
            {isAdmin && error.status === 409 && <a className="btn" href={adminHash("connections")}>Open connection settings</a>}
            {path && <a className="btn btn-quiet" href={connHash(conn.id)}>Go to root</a>}
          </div>
        </div>
      ) : loading && items.length === 0 ? (
        <div className="state-panel muted"><Spinner /> Loading…</div>
      ) : items.length === 0 ? (
        <EmptyState title="This folder is empty">{canWrite ? "Drop files here or use Upload files." : "There is nothing here yet."}</EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="entries">
            <thead>
              <tr>
                <th className="col-check">
                  <input type="checkbox" aria-label="Select all entries" checked={selected.size === items.length && items.length > 0}
                    onChange={(e) => setSelected(e.target.checked ? new Set(items.map((x) => x.name)) : new Set())} />
                </th>
                <th aria-sort={ariaSort("name")}><button className="th-btn" onClick={() => toggleSort("name")}>Name {sortIcon("name")}</button></th>
                <th className="col-mod" aria-sort={ariaSort("modified")}><button className="th-btn" onClick={() => toggleSort("modified")}>Modified {sortIcon("modified")}</button></th>
                <th className="col-size num" aria-sort={ariaSort("size")}><button className="th-btn" onClick={() => toggleSort("size")}>Size {sortIcon("size")}</button></th>
                <th className="col-menu"><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {items.map((e, i) => {
                const isSel = selected.has(e.name);
                return (
                  <tr key={e.name} ref={(el) => { rowRefs.current[i] = el; }} tabIndex={i === focusIdx ? 0 : -1}
                    data-testid="entry-row" data-name={e.name} data-kind={e.kind} aria-selected={isSel}
                    className={`${isSel ? "selected" : ""}${dropTarget === e.name ? " drop" : ""}`}
                    draggable={canWrite}
                    onClick={(ev) => selectRow(i, ev)}
                    onDoubleClick={() => open(e)}
                    onContextMenu={(ev) => { ev.preventDefault(); openMenu(ev.clientX, ev.clientY, e); }}
                    onDragStart={(ev) => {
                      const names = isSel ? [...selected] : [e.name];
                      if (!isSel) setSelected(new Set([e.name]));
                      ev.dataTransfer.setData("application/x-heapstash-entries", JSON.stringify(names));
                      ev.dataTransfer.effectAllowed = "move";
                    }}
                    onDragOver={(ev) => { if (canWrite && e.kind === "folder" && hasInternalDrag(ev)) { ev.preventDefault(); setDropTarget(e.name); } }}
                    onDragLeave={() => setDropTarget((t) => (t === e.name ? null : t))}
                    onDrop={(ev) => {
                      const names = readDrag(ev); setDropTarget(null);
                      if (names && e.kind === "folder" && !names.includes(e.name)) { ev.preventDefault(); void moveNames(names, joinPath(path, e.name)); }
                    }}>
                    <td className="col-check" onClick={(ev) => ev.stopPropagation()}>
                      <input type="checkbox" aria-label={`Select ${e.name}`} checked={isSel}
                        onChange={() => setSelected((s) => { const n = new Set(s); if (n.has(e.name)) n.delete(e.name); else n.add(e.name); return n; })} />
                    </td>
                    <td className="col-name">
                      <span className="entry-name">
                        {e.kind === "folder" ? <Folder size={18} className="ico-folder" aria-label="Folder" /> : e.kind === "link" ? <Link2 size={18} className="ico-link" aria-label="Link" /> : <File size={18} className="ico-file" aria-label="File" />}
                        {e.kind === "folder" ? <a href={connHash(conn.id, joinPath(path, e.name))} onClick={(ev) => ev.stopPropagation()} draggable={false}>{e.name}</a> : <span title={e.name}>{e.name}</span>}
                        {e.kind === "link" && <span className="muted"> (link)</span>}
                      </span>
                    </td>
                    <td className="col-mod muted">{formatDate(e.modifiedAt)}</td>
                    <td className="col-size num muted">{e.kind === "folder" ? "" : formatSize(e.size)}</td>
                    <td className="col-menu" onClick={(ev) => ev.stopPropagation()}>
                      <button className="icon-btn" data-testid="row-menu-button" aria-label={`Actions for ${e.name}`} aria-haspopup="menu"
                        onClick={(ev) => { const r = ev.currentTarget.getBoundingClientRect(); openMenu(r.right - 180, r.bottom + 4, e); }}>
                        <MoreHorizontal size={18} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="listing-foot muted">
            <span>Showing {items.length} of {total}</span>
            {items.length < total && (
              <button className="btn" onClick={() => void load(items.length)} disabled={loadingMore} data-testid="load-more">
                {loadingMore && <Spinner />} Load more
              </button>
            )}
          </div>
        </div>
      )}

      {fileDrag && <div className="drop-overlay" aria-hidden><div><Upload size={32} /><p>Drop files to upload</p><p className="muted">to {conn.name}{path ? ` / ${path}` : ""}</p></div></div>}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.targets)} onClose={() => setMenu(null)} />}
      {dlg?.t === "folder" && <NewFolderDialog conn={conn} path={path} onClose={() => setDlg(null)} onDone={refresh} />}
      {dlg?.t === "rename" && <RenameDialog conn={conn} path={path} entry={dlg.entry} onClose={() => setDlg(null)} onDone={refresh} />}
      {dlg?.t === "delete" && <DeleteDialog conn={conn} path={path} entries={dlg.entries} onClose={() => setDlg(null)} onDone={refresh} />}
      {dlg?.t === "move" && <MoveDialog conn={conn} startPath={path} currentPath={path} moving={dlg.entries} onClose={() => setDlg(null)} onDone={refresh} />}
      {dlg?.t === "preview" && <PreviewDialog conn={conn} path={path} entry={dlg.entry} onClose={() => setDlg(null)} onDownload={() => download(dlg.entry)} />}
    </section>
  );
}
