"use client";
import { TableSkeleton } from "@/components/LoadingSkeleton";
import { usePointerTranslations } from "@/lib/i18n";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Modal } from "@/components/Modal";
import { ConfirmDialog, EmptyState, Icon, PageHeader, StateWord } from "@/components/ui";
import Link from "next/link";

import type { ManagedApplication } from "@/lib/app-address";

interface Instance {
  id: string;
  name: string;
  color: string;
  modelGroupId: string | null;
  managedApplication?: ManagedApplication | null;
}
interface Group {
  id: string;
  name: string;
}

export default function InstancesPage() {
  const translateInterface = usePointerTranslations();

  const [instances, setInstances] = useState<Instance[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<Instance | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [i, g] = await Promise.all([api.get<Instance[]>("/api/instances"), api.get<Group[]>("/api/groups")]);
      setInstances(i);
      setGroups(g);
    } catch {
      setError(translateInterface("Failed to load"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function remove(id: string) {
    if (deleting) return;
    setDeleting(true);
    try {
      await api.del(`/api/instances/${encodeURIComponent(id)}`);
      setRemoving(null);
      await load();
    } catch {
      setError(translateInterface("Delete failed"));
    } finally { setDeleting(false); }
  }

  const groupName = (id: string | null) => (id ? groups.find((g) => g.id === id)?.name ?? id : null);

  return (
    <div className="page">
      <PageHeader title={translateInterface("Apps and keys")} description={translateInterface("The apps and tools that use your AI. Each has a model group, which holds the models it may use, and its own API keys.")}
        actions={<button className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} />{translateInterface("Add an app or tool")}</button>} />

      {error && <div className="notice danger" role="alert"><Icon name="fail" /><div><span>{error}</span>{!loading && <button className="btn-sm" onClick={load}>{translateInterface("Retry")}</button>}</div></div>}

      {loading ? (
        <TableSkeleton label={translateInterface("Loading apps")} columns={[translateInterface("App"), translateInterface("ID"), translateInterface("Model group"), ""]} />
      ) : instances.length === 0 ? (
        <EmptyState icon="key" title={translateInterface("No apps yet.")} actions={<button className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} />{translateInterface("Add an app or tool")}</button>}>
          <p>{translateInterface("Apps you install in YouEye appear here by themselves. Add any other app or tool yourself, then give it an API key.")}</p>
        </EmptyState>
      ) : (
        <ul className="list" aria-label={translateInterface("Apps")}>
          {instances.map((i) => {
            const group = groupName(i.modelGroupId);
            return <li className="list-row wide" key={i.id}>
              <span className="row-lead"><span className="swatch lg" style={{ background: i.color }} aria-hidden="true" /></span>
              <span className="row-main">
                <Link href={`/instances/${encodeURIComponent(i.id)}`}><strong>{i.name}</strong></Link>
                {i.managedApplication ? <span className="row-sub">{translateInterface("Connected by YouEye")}</span> : <code className="row-sub">{i.id}</code>}
              </span>
              <span className="row-meta">
                <Icon name="layers" size={16} />
                {group && i.modelGroupId && groups.some((g) => g.id === i.modelGroupId) ? <Link href={`/groups/${encodeURIComponent(i.modelGroupId)}`}>{group}</Link> : group ? <span>{group}</span> : <StateWord tone="warning">{translateInterface("No group")}</StateWord>}
              </span>
              <span className="row-end">
                <Link className="btn btn-sm" href={`/instances/${encodeURIComponent(i.id)}`} aria-label={translateInterface("Open {value0}", { value0: i.name })}>{translateInterface("Open")}</Link>
                {!i.managedApplication && <button className="icon-button danger" title={translateInterface("Delete")} aria-label={translateInterface("Delete {name}", { name: i.name })} onClick={() => setRemoving(i)}><Icon name="trash" size={16} /></button>}
              </span>
            </li>;
          })}
        </ul>
      )}

      {removing && <ConfirmDialog title={translateInterface("Delete {name}?", {name: removing.name})} confirmLabel={translateInterface("Delete app and keys")} busy={deleting} busyLabel={translateInterface("Deleting…")} onCancel={() => setRemoving(null)} onConfirm={() => void remove(removing.id)}>
        <p>{translateInterface("Its API keys go with it, and requests with them are refused. The app itself is not touched.")}</p>
      </ConfirmDialog>}
      {creating && (
        <CreateInstanceModal
          groups={groups}
          onClose={() => setCreating(false)}
          onCreated={() => {
            setCreating(false);
            load();
          }}
        />
      )}
    </div>
  );
}

function CreateInstanceModal({
  groups,
  onClose,
  onCreated,
}: {
  groups: Group[];
  onClose: () => void;
  onCreated: () => void;
}) {
  const translateInterface = usePointerTranslations();

  const [name, setName] = useState("");
  const [modelGroupId, setModelGroupId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api.post("/api/instances", { name, modelGroupId: modelGroupId || undefined });
      onCreated();
    } catch {
      setError(translateInterface("Failed to create"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={translateInterface("Add an app or tool")} onClose={onClose}>
      <form className="form-stack" onSubmit={submit}>
        <div className="field">
          <label htmlFor="new-instance-name">{translateInterface("Name")}</label>
          <input id="new-instance-name" value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
          <span className="help">{translateInterface("Usually the app's name, so you can tell its requests apart.")}</span>
        </div>
        <div className="field">
          <label htmlFor="new-instance-group">{translateInterface("Model group")}</label>
          <select id="new-instance-group" value={modelGroupId} onChange={(e) => setModelGroupId(e.target.value)}>
            <option value="">{translateInterface("Default group")}</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>
          <span className="help">{translateInterface("The models this app may use. Leave it on the default group if unsure.")}</span>
        </div>
        {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
        <div className="dialog-actions">
          <button type="button" onClick={onClose}>
            {translateInterface("Cancel")}</button>
          <button className="btn-primary" type="submit" disabled={busy}>
            {busy ? translateInterface("Creating…") : translateInterface("Create")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
