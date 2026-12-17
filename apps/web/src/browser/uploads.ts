import { useSyncExternalStore } from "react";
import { apiUrl, connUrl, getCsrfToken, notifyUnauthorized, q } from "../api";

export type UploadState = "queued" | "uploading" | "conflict" | "done" | "failed" | "cancelled" | "skipped";
export type UploadJob = {
  id: number; connectionId: string; connectionName: string; folder: string; file: File; name: string;
  state: UploadState; loaded: number; error?: string;
};
type ConflictMode = "fail" | "replace" | "keep-both";

const MAX_PARALLEL = 2;
let nextId = 1;
let jobs: UploadJob[] = [];
const xhrs = new Map<number, XMLHttpRequest>();
const modes = new Map<number, ConflictMode>();
const listeners = new Set<() => void>();
const doneListeners = new Set<(job: UploadJob) => void>();

function emit() { jobs = [...jobs]; listeners.forEach((l) => l()); }
function patch(id: number, p: Partial<UploadJob>) {
  jobs = jobs.map((j) => (j.id === id ? { ...j, ...p } : j));
  listeners.forEach((l) => l());
}

export function useUploads(): UploadJob[] {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => jobs);
}
export function onUploadFinished(fn: (job: UploadJob) => void) {
  doneListeners.add(fn);
  return () => { doneListeners.delete(fn); };
}

export function enqueueUploads(connectionId: string, connectionName: string, folder: string, files: File[]) {
  for (const file of files) {
    const id = nextId++;
    jobs.push({ id, connectionId, connectionName, folder, file, name: file.name, state: "queued", loaded: 0 });
    modes.set(id, "fail");
  }
  emit();
  pump();
}

function pump() {
  const running = jobs.filter((j) => j.state === "uploading").length;
  let free = MAX_PARALLEL - running;
  for (const j of jobs) {
    if (free <= 0) break;
    if (j.state === "queued") { free--; start(j); }
  }
}

function start(job: UploadJob) {
  patch(job.id, { state: "uploading", loaded: 0, error: undefined });
  const xhr = new XMLHttpRequest();
  xhrs.set(job.id, xhr);
  const url = connUrl(job.connectionId, "/upload") + q({ path: job.folder, name: job.name, conflict: modes.get(job.id) ?? "fail" });
  xhr.open("POST", apiUrl(url));
  xhr.setRequestHeader("x-csrf-token", getCsrfToken());
  xhr.setRequestHeader("content-type", "application/octet-stream");
  xhr.upload.onprogress = (e) => { if (e.lengthComputable) patch(job.id, { loaded: e.loaded }); };
  const finish = (p: Partial<UploadJob>) => {
    xhrs.delete(job.id);
    patch(job.id, p);
    const latest = jobs.find((j) => j.id === job.id)!;
    if (latest.state === "done") doneListeners.forEach((fn) => fn(latest));
    pump();
  };
  xhr.onload = () => {
    let body: { code?: string; message?: string; name?: string } = {};
    try { body = JSON.parse(xhr.responseText); } catch { /* ignore */ }
    if (xhr.status === 201) finish({ state: "done", loaded: job.file.size, name: body.name ?? job.name });
    else if (xhr.status === 409 && body.code === "NAME_CONFLICT") finish({ state: "conflict" });
    else {
      if (xhr.status === 401) notifyUnauthorized();
      finish({ state: "failed", error: body.message ?? `Upload failed (${xhr.status})` });
    }
  };
  xhr.onerror = () => finish({ state: "failed", error: "Network error during upload." });
  xhr.onabort = () => finish({ state: "cancelled" });
  xhr.send(job.file);
}

export function resolveConflict(id: number, choice: "replace" | "keep-both" | "skip") {
  if (choice === "skip") { patch(id, { state: "skipped" }); return; }
  modes.set(id, choice);
  patch(id, { state: "queued" });
  pump();
}
export function cancelUpload(id: number) {
  const xhr = xhrs.get(id);
  if (xhr) { xhr.abort(); return; }
  patch(id, { state: "cancelled" });
}
export function retryUpload(id: number) { patch(id, { state: "queued", loaded: 0, error: undefined }); pump(); }
export function clearFinished() {
  jobs = jobs.filter((j) => j.state === "queued" || j.state === "uploading" || j.state === "conflict");
  listeners.forEach((l) => l());
}
