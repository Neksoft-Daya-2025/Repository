"use client";

import { ChangeEvent, FormEvent, useEffect, useRef, useState } from "react";
import { Download, FileText, RefreshCcw, Search, Share2, Upload } from "lucide-react";

type TrademarkFile = {
  id: string; originalName: string; classification: string; updatedAt: string; expiresAt?: string | null;
  currentVersion?: { scanStatus: string; sizeBytes: string; uploadedAt: string } | null;
};
type Result = { data: TrademarkFile[]; pagination: { page: number; totalPages: number; totalItems: number } };
type Props = { token: string; apiBase: string; onShare: (file: TrademarkFile) => void };

export function TrademarkSegment({ token, apiBase, onShare }: Props) {
  const [result, setResult] = useState<Result>({ data: [], pagination: { page: 1, totalPages: 0, totalItems: 0 } });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [query, setQuery] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [page, setPage] = useState(1);
  const [files, setFiles] = useState<File[]>([]);
  const [expiry, setExpiry] = useState("");
  const [description, setDescription] = useState("");
  const [editing, setEditing] = useState<TrademarkFile | null>(null);
  const [editedExpiry, setEditedExpiry] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  async function request<T,>(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
    const response = await fetch(`${apiBase}${path}`, { ...init, signal, headers: {
      Authorization: `Bearer ${token}`, ...(typeof init.body === "string" ? { "Content-Type": "application/json" } : {})
    } });
    const body = await response.json();
    if (!response.ok) throw new Error(typeof body.message === "string" ? body.message : "Unable to complete this action");
    return body;
  }
  async function load(signal?: AbortSignal, clearError = true) {
    setLoading(true);
    if (clearError) setError("");
    try {
      const data = await request<Result>(`/trademarks?${new URLSearchParams({ q: appliedQuery, page: String(page) })}`, {}, signal);
      if (!signal?.aborted) setResult(data);
    } catch (caught) { if (!signal?.aborted) setError(caught instanceof Error ? caught.message : "Unable to load Trademark files"); }
    finally { if (!signal?.aborted) setLoading(false); }
  }
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [token, apiBase, appliedQuery, page]);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!files.length || !expiry) return;
    setBusy(true); setError(""); setMessage("");
    let completed = 0;
    try {
      for (const file of files) {
        const form = new FormData();
        form.append("expiresAt", expiry);
        if (description.trim()) form.append("description", description.trim());
        form.append("file", file);
        await request("/trademarks/upload", { method: "POST", body: form });
        completed++;
        // Remove completed items immediately so a retry cannot upload them twice.
        setFiles((current) => current.filter((item) => item !== file));
      }
      if (fileInput.current) fileInput.current.value = "";
      setDescription("");
      setMessage(`${completed} file${completed === 1 ? "" : "s"} uploaded. Antivirus scanning is queued; refresh to see the latest status.`);
    } catch (caught) { setError(`${completed ? `${completed} uploaded. ` : ""}${caught instanceof Error ? caught.message : "Upload failed"} Remaining files can be retried.`); }
    finally { setBusy(false); await load(undefined, false); }
  }
  async function saveExpiry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || !editedExpiry) return;
    setBusy(true); setError("");
    try {
      await request(`/trademarks/${editing.id}/expiry`, { method: "PATCH", body: JSON.stringify({ expiresAt: editedExpiry }) });
      setEditing(null); setMessage("Expiry date updated."); await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Unable to update expiry"); }
    finally { setBusy(false); }
  }
  async function download(file: TrademarkFile) {
    setBusy(true); setError("");
    try {
      const response = await fetch(`${apiBase}/files/${file.id}/download`, { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error("Unable to download this file. Check your access and scan status.");
      const url = URL.createObjectURL(await response.blob());
      const anchor = document.createElement("a"); anchor.href = url; anchor.download = file.originalName;
      document.body.appendChild(anchor); anchor.click(); anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Download failed"); }
    finally { setBusy(false); }
  }
  const today = new Date().toLocaleDateString("en-CA");
  return <section className="trademark-segment" aria-label="Trademark file management">
    <article className="panel">
      <div className="panel-header"><div><h2>Upload Trademark files</h2><p>Keep registrations, certificates, renewals, and supporting documents together with an expiry date.</p></div><Upload aria-hidden="true" size={24} /></div>
      <form className="trademark-upload-form" onSubmit={upload}>
        <label><span>Files</span><input ref={fileInput} type="file" multiple required disabled={busy} onChange={(event: ChangeEvent<HTMLInputElement>) => setFiles(Array.from(event.target.files ?? []))} /><small>Choose any document format. Executable files remain blocked by repository policy.</small></label>
        <label><span>Expiry date</span><input type="date" value={expiry} min={today} required disabled={busy} onChange={(event) => setExpiry(event.target.value)} /><small>Applies to each file in this upload.</small></label>
        <label className="trademark-description"><span>Description (optional)</span><textarea value={description} rows={2} disabled={busy} onChange={(event) => setDescription(event.target.value)} /></label>
        {files.length ? <p className="trademark-selection">{files.map((file) => file.name).join(", ")}</p> : null}
        <button className="primary-button" type="submit" disabled={busy || !files.length || !expiry}><Upload aria-hidden="true" size={16} />{busy ? "Working…" : "Upload files"}</button>
      </form>
    </article>
    {error ? <p className="error-text" role="alert">{error}</p> : null}
    {message ? <p className="loading-banner" role="status">{message}</p> : null}
    {editing ? <form className="panel trademark-expiry-form" onSubmit={saveExpiry}>
      <label><span>Expiry date for {editing.originalName}</span><input type="date" value={editedExpiry} min={today} onChange={(event) => setEditedExpiry(event.target.value)} required disabled={busy} /></label>
      <button className="primary-button" type="submit" disabled={busy}>Save expiry</button>
      <button className="secondary-button" type="button" disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
    </form> : null}
    <article className="panel">
      <div className="panel-header"><div><h2>Trademark files</h2><p>{result.pagination.totalItems} files · expiry and scan status</p></div><button className="secondary-button" type="button" disabled={loading || busy} onClick={() => void load()}><RefreshCcw aria-hidden="true" size={16} />Refresh</button></div>
      <form className="trademark-search" onSubmit={(event) => { event.preventDefault(); setAppliedQuery(query); setPage(1); }}>
        <label><span className="sr-only">Search Trademark files</span><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search Trademark files…" /></label>
        <button className="secondary-button" type="submit"><Search aria-hidden="true" size={16} />Search</button>
      </form>
      {loading ? <p role="status">Loading Trademark files…</p> : null}
      <div className="trademark-table-scroll"><table className="trademark-table"><thead><tr><th scope="col">File</th><th scope="col">Expiry date</th><th scope="col">Expiry status</th><th scope="col">Scan</th><th scope="col">Actions</th></tr></thead>
        <tbody>{result.data.map((file) => {
          const expiryTime = file.expiresAt ? new Date(file.expiresAt).getTime() : null;
          const status = expiryTime === null ? "No expiry" : expiryTime < Date.now() ? "Expired" : expiryTime - Date.now() <= 30 * 86400000 ? "Due within 30 days" : "Active";
          return <tr key={file.id}><td><span className="trademark-file-name"><FileText aria-hidden="true" size={19} />{file.originalName}</span></td>
            <td>{file.expiresAt ? new Date(file.expiresAt).toLocaleDateString(undefined, { timeZone: "UTC" }) : "—"}</td><td><span className={`trademark-expiry-status${status === "Expired" ? " expired" : status === "Due within 30 days" ? " due" : ""}`}>{status}</span></td>
            <td>{file.currentVersion?.scanStatus ?? "Unavailable"}</td><td><div className="trademark-file-actions">
              <button className="secondary-button" type="button" disabled={busy} onClick={() => { setEditing(file); setEditedExpiry(file.expiresAt?.slice(0, 10) ?? ""); }}>Edit expiry</button>
              <button className="row-icon-button" type="button" aria-label={`Download ${file.originalName}`} title="Download" disabled={busy || file.currentVersion?.scanStatus !== "CLEAN"} onClick={() => void download(file)}><Download aria-hidden="true" size={17} /></button>
              <button className="row-icon-button" type="button" aria-label={`Share ${file.originalName}`} title="Share" disabled={busy} onClick={() => onShare(file)}><Share2 aria-hidden="true" size={17} /></button>
            </div></td></tr>;
        })}</tbody></table></div>
      {!loading && result.data.length === 0 ? <p className="empty-state">{appliedQuery ? "No matching Trademark files." : "No Trademark files yet. Upload your first file with an expiry date above."}</p> : null}
      {result.pagination.totalPages > 1 ? <div className="trademark-pagination"><button className="secondary-button" type="button" disabled={loading || page <= 1} onClick={() => setPage((value) => value - 1)}>Previous</button><span>Page {page} of {result.pagination.totalPages}</span><button className="secondary-button" type="button" disabled={loading || page >= result.pagination.totalPages} onClick={() => setPage((value) => value + 1)}>Next</button></div> : null}
    </article>
  </section>;
}
