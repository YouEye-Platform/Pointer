"use client";
import { CardsSkeleton } from "@/components/LoadingSkeleton";
import { usePointerTranslations, usePointerFormats } from "@/lib/i18n";


import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/Modal";
import { useModelKindLabel } from "@/components/ModelKindBadge";
import { api } from "@/lib/api";
import { JOB_ORDER } from "@/lib/model-kind";
import type { GroupSummary } from "@/lib/groups";
import { IconAvatar } from "@/components/IconAvatar";
import { ConfirmDialog, EmptyState, Icon, PageHeader, StateWord } from "@/components/ui";

export default function GroupsPage() {
  const translateInterface = usePointerTranslations();
  const kindLabel = useModelKindLabel();
  const format = usePointerFormats();

  const router = useRouter();
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [status, setStatus] = useState("");
  const [confirming, setConfirming] = useState<GroupSummary | null>(null);
  const [removing, setRemoving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setGroups(await api.get<GroupSummary[]>("/api/groups"));
    } catch {
      setError(translateInterface("Failed to load groups"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  async function setDefault(group: GroupSummary) {
    setError("");
    try {
      await api.put(`/api/groups/${encodeURIComponent(group.id)}/set-default`);
      setStatus(translateInterface("{name} is now the default group.", {name: group.name}));
      await load();
    } catch {
      setError(translateInterface("Failed to set default group"));
    }
  }

  async function remove(group: GroupSummary) {
    setRemoving(true);
    setError("");
    try {
      await api.del(`/api/groups/${encodeURIComponent(group.id)}`);
      setConfirming(null);
      setStatus(translateInterface("{name} deleted.", {name: group.name}));
      await load();
    } catch {
      setConfirming(null);
      setError(translateInterface("Failed to delete group"));
    } finally {
      setRemoving(false);
    }
  }

  return (
    <div className="page">
      <PageHeader title={translateInterface("Model groups")} description={translateInterface("A group is the list of models an app may use, in the order Pointer tries them. Choose a group for each app under Apps and keys.")}
        actions={<button className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} />{translateInterface("New group")}</button>} />
      <p className="sr-only" aria-live="polite">{status}</p>
      {error && <div className="notice danger" role="alert"><Icon name="fail" /><div><span>{error}</span>{!loading && <button className="btn-sm" onClick={load}>{translateInterface("Retry")}</button>}</div></div>}
      {loading ? (
        <CardsSkeleton label={translateInterface("Loading model groups")} className="stack" />
      ) : groups.length === 0 ? (
        <EmptyState icon="layers" title={translateInterface("No model groups")} actions={<button className="btn-primary" onClick={() => setCreating(true)}><Icon name="plus" size={16} />{translateInterface("New group")}</button>}>
          <p>{translateInterface("Create a group, add the models your apps may use, then choose it for an app.")}</p>
        </EmptyState>
      ) : (
        <ul className="list" aria-label={translateInterface("Model groups")}>
          {groups.map((group) => (
            <li className="list-row no-lead wide" key={group.id}>
              <span className="row-main">
                <Link href={`/groups/${encodeURIComponent(group.id)}`}><strong>{group.name}</strong></Link>
                <span className="row-sub">{group.kindCounts && Object.keys(group.kindCounts).length > 0
                  ? JOB_ORDER.filter(kind => group.kindCounts![kind]).map(kind => `${kindLabel(kind)} ${format.number(group.kindCounts![kind]!)}`).join(", ")
                  : translateInterface("{models} models, {enabled} enabled", {models: group.entryCount, enabled: group.enabledEntryCount})}</span>
              </span>
              <span className="row-meta group-preview">
                {group.previewEntries.length === 0 ? <span className="muted">{translateInterface("No models yet")}</span> : group.previewEntries.map((entry) => <span className="model-pill" key={entry.id}><IconAvatar iconKey={entry.modelIconKey} name={entry.modelName} size={16} />{entry.alias || entry.modelName}</span>)}
                {group.enabledEntryCount > group.previewEntries.length && <span className="muted">{translateInterface("+{count} more", {count: format.number(group.enabledEntryCount - group.previewEntries.length)})}</span>}
              </span>
              <span className="row-end below">
                {group.isDefault ? <StateWord tone="success" icon="star">{translateInterface("Default")}</StateWord> : <button className="btn-sm btn-quiet" onClick={() => setDefault(group)}>{translateInterface("Set as default")}</button>}
                <Link className="btn btn-sm" href={`/groups/${encodeURIComponent(group.id)}`} aria-label={translateInterface("Open {value0}", { value0: group.name })}>{translateInterface("Open")}</Link>
                {!group.isDefault && <button className="icon-button danger" title={translateInterface("Delete group")} aria-label={translateInterface("Delete {name}", {name: group.name})} onClick={() => setConfirming(group)}><Icon name="trash" size={16} /></button>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {groups.some(group => group.isDefault) && <p className="help">{translateInterface("New apps start with the default group, and the stars on Models add to it. It cannot be deleted.")}</p>}
      {confirming && <ConfirmDialog title={translateInterface("Delete {name}?", {name: confirming.name})} confirmLabel={translateInterface("Delete group")} busy={removing} busyLabel={translateInterface("Deleting…")} onCancel={() => setConfirming(null)} onConfirm={() => void remove(confirming)}>
        <p>{translateInterface("Its model list and routing choices are removed. Apps that use it are left without a group until you choose another.")}</p>
      </ConfirmDialog>}
      {creating && <CreateGroupModal onClose={() => setCreating(false)} onCreated={(group) => {
        setCreating(false);
        router.push(`/groups/${encodeURIComponent(group.id)}`);
      }} />}
    </div>
  );
}

function CreateGroupModal({ onClose, onCreated }: { onClose: () => void; onCreated: (group: GroupSummary) => void }) {
  const translateInterface = usePointerTranslations();

  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      onCreated(await api.post<GroupSummary>("/api/groups", { name }));
    } catch {
      setError(translateInterface("Failed to create group"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title={translateInterface("New model group")} onClose={onClose}>
      <form className="form-stack" onSubmit={submit}>
        <div className="field"><label htmlFor="group-name">{translateInterface("Name")}</label><input id="group-name" autoFocus required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
          <span className="help">{translateInterface("A name you will recognise, such as Everyday or Fast and cheap. You add models on the next page.")}</span></div>
        {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
        <div className="dialog-actions"><button type="button" onClick={onClose}>{translateInterface("Cancel")}</button><button className="btn-primary" disabled={busy || !name.trim()}>{busy ? translateInterface("Creating…") : translateInterface("Create group")}</button></div>
      </form>
    </Modal>
  );
}
