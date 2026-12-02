"use client";

import { FormEvent, useEffect, useState } from "react";
import { ChevronDown, FolderPlus, FolderTree, RefreshCcw, XCircle } from "lucide-react";

type Folder = { id: string; parentId: string | null; name: string; fileCount: number; lockedAt: string | null };
type Props = {
  department: { id: string; name: string };
  token: string;
  apiBase: string;
  onOpenFolder: (id: string) => void;
  onClose: () => void;
};

export function DepartmentFolderTree({ department, token, apiBase, onOpenFolder, onClose }: Props) {
  const [folders, setFolders] = useState<Folder[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState<Folder | null>(null);
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function request<T,>(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
    const response = await fetch(`${apiBase}${path}`, { ...init, signal, headers: {
      Authorization: `Bearer ${token}`, ...(init.body ? { "Content-Type": "application/json" } : {})
    } });
    const result = await response.json();
    if (!response.ok) throw new Error(typeof result.message === "string" ? result.message : "Unable to load department folders");
    return result;
  }

  async function load(signal?: AbortSignal) {
    setLoading(true);
    setError("");
    try {
      const result = await request<{ data: Folder[] }>(`/folders/department/${department.id}/tree`, {}, signal);
      if (!signal?.aborted) {
        setFolders(result.data);
        const ids = new Set(result.data.map((folder) => folder.id));
        setExpanded((previous) => new Set([...previous, ...result.data.filter((folder) => !folder.parentId || !ids.has(folder.parentId)).map((folder) => folder.id)]));
      }
    } catch (caught) {
      if (!signal?.aborted) setError(caught instanceof Error ? caught.message : "Unable to load folders");
    } finally { if (!signal?.aborted) setLoading(false); }
  }

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [department.id, token, apiBase]);

  async function createFolder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setError("");
    setMessage("");
    try {
      await request("/folders", { method: "POST", body: JSON.stringify({
        name: name.trim(), ...(creating ? { parentId: creating.id } : { departmentId: department.id })
      }) });
      if (creating) setExpanded((previous) => new Set([...previous, creating.id]));
      setName("");
      setCreating(null);
      setMessage("Folder created.");
      await load();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Unable to create folder"); }
    finally { setSaving(false); }
  }

  const folderIds = new Set(folders.map((folder) => folder.id));
  const roots = folders.filter((folder) => !folder.parentId || !folderIds.has(folder.parentId));
  const children = new Map<string, Folder[]>();
  for (const folder of folders) {
    if (folder.parentId) {
      const siblings = children.get(folder.parentId) ?? [];
      siblings.push(folder);
      children.set(folder.parentId, siblings);
    }
  }

  function renderFolders(items: Folder[], ancestors = new Set<string>()) {
    return <ul className="department-folder-branches">
      {items.filter((folder) => !ancestors.has(folder.id)).map((folder) => {
        const nested = children.get(folder.id) ?? [];
        const isExpanded = expanded.has(folder.id);
        return <li key={folder.id}>
          <div className="department-folder-node">
            {nested.length > 0 ? <button className="tree-toggle" type="button" aria-label={`${isExpanded ? "Collapse" : "Expand"} ${folder.name}`} aria-expanded={isExpanded}
              onClick={() => setExpanded((previous) => { const next = new Set(previous); if (next.has(folder.id)) next.delete(folder.id); else next.add(folder.id); return next; })}>
              <ChevronDown aria-hidden="true" size={16} style={{ transform: isExpanded ? undefined : "rotate(-90deg)" }} />
            </button> : <span className="tree-toggle-space" />}
            <button className="department-folder-name" type="button" onClick={() => onOpenFolder(folder.id)} title={`Open ${folder.name} in Repository`}>
              <FolderTree aria-hidden="true" size={19} /><span>{folder.name}<small>{folder.fileCount} files{folder.lockedAt ? " · Locked" : ""}</small></span>
            </button>
            <button className="secondary-button" type="button" disabled={saving} aria-label={`Create subfolder in ${folder.name}`}
              onClick={() => { setCreating(folder); setName(""); setError(""); setMessage(""); }}>
              <FolderPlus aria-hidden="true" size={16} /><span>New subfolder</span>
            </button>
          </div>
          {nested.length > 0 && isExpanded ? renderFolders(nested, new Set([...ancestors, folder.id])) : null}
        </li>;
      })}
    </ul>;
  }

  return <section className="department-folder-panel" aria-label={`${department.name} folder tree`}>
    <div className="panel-header">
      <div><h3>{department.name} folders</h3><p>Expand folders to browse the hierarchy. Select a folder to open its files.</p></div>
      <div className="heading-actions">
        <button className="secondary-button" type="button" disabled={loading || saving} onClick={() => void load()}><RefreshCcw aria-hidden="true" size={16} />Refresh</button>
        <button className="text-button" type="button" onClick={onClose} aria-label="Close department folders"><XCircle aria-hidden="true" size={20} /></button>
      </div>
    </div>
    {error ? <p className="error-text" role="alert">{error}</p> : null}
    {message ? <p className="loading-banner" role="status">{message}</p> : null}
    {loading ? <p role="status">Loading folders…</p> : renderFolders(roots)}
    {!loading && !error && folders.length === 0 ? <p className="empty-state">Create a main folder for {department.name}, then add subfolders inside it.</p> : null}
    {creating || (!loading && !error && folders.length === 0) ? <form className="department-folder-create" onSubmit={createFolder}>
      <label><span>{creating ? `New subfolder in ${creating.name}` : `Main folder for ${department.name}`}</span>
        <input value={name} onChange={(event) => setName(event.target.value)} placeholder={creating ? "e.g. Invoices" : department.name} required maxLength={255} disabled={saving} />
      </label>
      <button className="primary-button" type="submit" disabled={saving || !name.trim()}>{saving ? "Creating…" : "Create folder"}</button>
      {creating ? <button className="secondary-button" type="button" disabled={saving} onClick={() => setCreating(null)}>Cancel</button> : null}
    </form> : null}
  </section>;
}
