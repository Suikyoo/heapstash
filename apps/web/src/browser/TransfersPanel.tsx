import { useState } from "react";
import { Check, ChevronDown, ChevronUp, RotateCcw, X } from "lucide-react";
import { formatSize } from "../format";
import { cancelUpload, clearFinished, resolveConflict, retryUpload, useUploads } from "./uploads";

export function TransfersPanel() {
  const jobs = useUploads();
  const [collapsed, setCollapsed] = useState(false);
  if (!jobs.length) return null;
  const active = jobs.filter((j) => j.state === "queued" || j.state === "uploading" || j.state === "conflict").length;
  return (
    <section className="transfers" aria-label="Transfers">
      <header>
        <strong>{active ? `Uploading ${active} file${active === 1 ? "" : "s"}` : "Uploads finished"}</strong>
        <span className="spacer" />
        {!active && <button className="btn btn-quiet btn-sm" onClick={clearFinished}>Clear list</button>}
        <button className="icon-btn" onClick={() => setCollapsed(!collapsed)} aria-label={collapsed ? "Expand transfers" : "Collapse transfers"}>
          {collapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
      </header>
      {!collapsed && (
        <ul>
          {jobs.map((j) => {
            const pct = j.file.size ? Math.min(100, Math.round((j.loaded / j.file.size) * 100)) : j.state === "done" ? 100 : 0;
            return (
              <li key={j.id} data-state={j.state} data-testid="transfer-item">
                <div className="transfer-main">
                  <span className="transfer-name" title={j.name}>{j.name}</span>
                  <span className="muted transfer-sub">
                    {j.connectionName}{j.folder ? ` / ${j.folder}` : ""} · {formatSize(j.file.size)}
                  </span>
                  {(j.state === "uploading" || j.state === "queued") && (
                    <progress max={100} value={pct} aria-label={`Upload progress for ${j.name}`} />
                  )}
                  {j.state === "conflict" && (
                    <div className="transfer-conflict">
                      <span>A file named “{j.name}” already exists.</span>
                      <div className="row">
                        <button className="btn btn-sm" onClick={() => resolveConflict(j.id, "replace")}>Replace</button>
                        <button className="btn btn-sm" onClick={() => resolveConflict(j.id, "keep-both")}>Keep both</button>
                        <button className="btn btn-sm btn-quiet" onClick={() => resolveConflict(j.id, "skip")}>Skip</button>
                      </div>
                    </div>
                  )}
                  {j.state === "failed" && <span className="text-bad">{j.error}</span>}
                  {j.state === "cancelled" && <span className="muted">Cancelled</span>}
                  {j.state === "skipped" && <span className="muted">Skipped</span>}
                </div>
                <div className="transfer-side">
                  {j.state === "uploading" && <span className="muted">{pct}%</span>}
                  {j.state === "done" && <Check size={16} className="text-ok" aria-label="Done" />}
                  {(j.state === "uploading" || j.state === "queued") && (
                    <button className="icon-btn" onClick={() => cancelUpload(j.id)} aria-label={`Cancel upload of ${j.name}`}><X size={16} /></button>
                  )}
                  {(j.state === "failed" || j.state === "cancelled") && (
                    <button className="icon-btn" onClick={() => retryUpload(j.id)} aria-label={`Retry upload of ${j.name}`}><RotateCcw size={16} /></button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
