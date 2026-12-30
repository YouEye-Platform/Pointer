"use client";
import { DetailSkeleton } from "@/components/LoadingSkeleton";
import { usePointerTranslations } from "@/lib/i18n";

import { GroupRouting } from "@/components/GroupRouting";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { Fragment, useCallback, useEffect, useState } from "react";
import { Modal } from "@/components/Modal";
import { ConfirmDialog, EmptyState, Icon, PageHeader, StateWord } from "@/components/ui";
import { api } from "@/lib/api";
import type { CatalogDetailResponse } from "@/lib/catalog";
import type { GroupDetail, GroupEntry } from "@/lib/groups";
import { AddJobModal, AddModelModal, JobSection } from "@/components/GroupModels";
import { useModelKindLabel } from "@/components/ModelKindBadge";
import { JOB_ORDER, jobLists, jobsOf, movedInList, type ModelKind } from "@/lib/model-kind";
import { useAppProviderIcons } from "@/lib/app-provider-icons";
import { useProviderLabel } from "@/lib/provider-names";

export default function GroupDetailPage() {
  const translateInterface = usePointerTranslations();

  const id = decodeURIComponent(String(useParams<{ id: string }>().id));
  const router = useRouter();
  const [group, setGroup] = useState<GroupDetail | null>(null);
  const icons = useAppProviderIcons(group);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState<ModelKind | null>(null);
  const [choosingJob, setChoosingJob] = useState(false);
  const kindLabel = useModelKindLabel();
  const [renaming, setRenaming] = useState(false);
  const [changingProvider, setChangingProvider] = useState<GroupEntry | null>(null);
  const [busy, setBusy] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [removing, setRemoving] = useState<{ entry: GroupEntry; job: ModelKind } | null>(null);

  const load = useCallback(async () => {
    setError("");
    try {
      setGroup(await api.get<GroupDetail>(`/api/groups/${encodeURIComponent(id)}`));
    } catch {
      setError(translateInterface("Failed to load group"));
      setGroup(null);
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => { load(); }, [load]);

  async function setDefault() {
    setBusy("default");
    try {
      await api.put(`/api/groups/${encodeURIComponent(id)}/set-default`);
      await load();
    } catch {
      setError(translateInterface("Failed to set default group"));
    } finally {
      setBusy("");
    }
  }

  async function rename(name: string) {
    if (!group || name === group.name) {
      setRenaming(false);
      return;
    }
    setBusy("rename");
    try {
      await api.put(`/api/groups/${encodeURIComponent(id)}`, { name });
      await load();
      setRenaming(false);
    } catch {
      setError(translateInterface("Failed to rename group"));
    } finally {
      setBusy("");
    }
  }

  async function removeGroup() {
    if (!group || group.isDefault) return;
    setBusy("delete");
    try {
      await api.del(`/api/groups/${encodeURIComponent(id)}`);
      router.push("/groups");
    } catch {
      setConfirmDelete(false);
      setError(translateInterface("Failed to delete group"));
      setBusy("");
    }
  }

  async function updateEntry(entry: GroupEntry, changes: { alias?: string | null; enabled?: boolean; voice?: string | null; providerModelKey?: string; providerAccountId?: string }) {
    setBusy(entry.id);
    setError("");
    try {
      await api.put(`/api/groups/${encodeURIComponent(id)}/entries/${encodeURIComponent(entry.id)}`, changes);
      await load();
      return true;
    } catch {
      setError(translateInterface("Failed to update model"));
      return false;
    } finally {
      setBusy("");
    }
  }

  async function removeEntry(entry: GroupEntry, job: ModelKind) {
    setBusy(entry.id);
    try {
      await api.del(`/api/groups/${encodeURIComponent(id)}/entries/${encodeURIComponent(entry.id)}?kind=${job}`);
      setRemoving(null);
      await load();
    } catch {
      setRemoving(null);
      setError(translateInterface("Failed to remove model"));
    } finally {
      setBusy("");
    }
  }

  async function move(list: readonly GroupEntry[], job: ModelKind, entryId: string, delta: -1 | 1) {
    const ids = movedInList(list, entryId, delta);
    if (!ids) return;
    setBusy("reorder");
    try {
      await api.put(`/api/groups/${encodeURIComponent(id)}/entries/reorder`, { entryIds: ids, kind: job });
      await load();
    } catch {
      setError(translateInterface("Failed to reorder models"));
      await load();
    } finally {
      setBusy("");
    }
  }

  const lists = jobLists(group?.entries ?? []);
  const chat = lists.find(list => list.kind === "chat")?.entries ?? [];
  const missingJobs = JOB_ORDER.filter(kind => kind !== "chat" && !lists.some(list => list.kind === kind));

  if (loading) return <DetailSkeleton label={translateInterface("Loading group")} kind="group" />;
  if (!group) return <div className="page"><PageHeader back={{ href: "/groups", label: translateInterface("Back to groups") }} title={translateInterface("Model group")} />
    <EmptyState icon="layers" title={error || translateInterface("Group not found")} actions={<Link className="btn" href="/groups">{translateInterface("Back to groups")}</Link>}><p>{translateInterface("It may have been deleted. Open the list of groups to choose another.")}</p></EmptyState></div>;

  const enabledCount = group.entries.filter((entry) => entry.enabled).length;
  return (
    <div className="page">
      <PageHeader back={{ href: "/groups", label: translateInterface("Back to groups") }}
        leading={<span className="lead-icon" data-tone="primary"><Icon name="layers" /></span>}
        title={group.name}
        meta={<span className="page-meta">{group.isDefault && <StateWord tone="success" icon="star">{translateInterface("Default group")}</StateWord>}<span className="muted">{translateInterface("{models} models, {enabled} enabled", {models: group.entries.length, enabled: enabledCount})}</span></span>}
        actions={<>
          {!group.isDefault && <button disabled={busy === "default"} onClick={setDefault}><Icon name="star" size={16} />{translateInterface("Set as default")}</button>}
          <button disabled={busy === "rename"} onClick={() => setRenaming(true)}>{translateInterface("Rename")}</button>
          {!group.isDefault && <button className="icon-button danger" disabled={busy === "delete"} title={translateInterface("Delete group")} aria-label={translateInterface("Delete group")} onClick={() => setConfirmDelete(true)}><Icon name="trash" size={16} /></button>}
        </>} />
      {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}

      {group.usedBy && <p className="group-users">{group.usedBy.length === 0 ? translateInterface("No app uses this group yet.") : <>{translateInterface("Used by")} {group.usedBy.map((user, index) => <Fragment key={user.instanceId}>{index > 0 && ", "}<Link href={`/instances/${encodeURIComponent(user.instanceId)}`}>{user.name}</Link></Fragment>)}</>}</p>}
      <p className="section-lede">{translateInterface("One list for each job. An app gets the first model that is on, unless it asks for another by name or alias.")}</p>

      {(chat.length ? lists : [{ kind: "chat" as const, entries: chat }, ...lists]).map(({ kind, entries }) =>
        <JobSection key={kind} job={kind} entries={entries} icons={icons} busy={busy} onAdd={() => setAdding(kind)} onMove={(entryId, delta) => move(entries, kind, entryId, delta)}
          onUpdate={updateEntry} onRemove={(entry) => setRemoving({ entry, job: kind })} onChangeProvider={setChangingProvider} />)}
      {missingJobs.length > 0 && <div><button onClick={() => setChoosingJob(true)}><Icon name="plus" size={16} />{translateInterface("Add another job")}</button></div>}

      <GroupRouting groupId={id} entries={chat} />

      {confirmDelete && <ConfirmDialog title={translateInterface("Delete {name}?", {name: group.name})} confirmLabel={translateInterface("Delete group")} busy={busy === "delete"} busyLabel={translateInterface("Deleting…")} onCancel={() => setConfirmDelete(false)} onConfirm={() => void removeGroup()}>
        <p>{translateInterface("Its model list and routing choices are removed. Apps that use it are left without a group until you choose another.")}</p>
      </ConfirmDialog>}
      {removing && <ConfirmDialog title={translateInterface("Remove {model}?", {model: removing.entry.modelName})} confirmLabel={translateInterface("Remove")} busy={busy === removing.entry.id} busyLabel={translateInterface("Removing…")} onCancel={() => setRemoving(null)} onConfirm={() => void removeEntry(removing.entry, removing.job)}>
        {removing.job === "embedding" && removing.entry.searchApps?.length
          ? <p>{translateInterface("{apps} built a search on this model. Another model cannot read it: search stops working there until you add this model again or the app builds its search anew.", {apps: new Intl.ListFormat(translateInterface.locale).format(removing.entry.searchApps.map(app => app.name))})}</p>
          : jobsOf(removing.entry).length > 1
            ? <p>{translateInterface("It leaves the list {job} and stays in the group's other lists.", {job: kindLabel(removing.job)})}</p>
            : <p>{translateInterface("Apps using {group} can no longer ask for this model here. You can add it again later.", {group: group.name})}</p>}
      </ConfirmDialog>}
      {choosingJob && <AddJobModal jobs={missingJobs} onClose={() => setChoosingJob(false)} onChoose={(job) => { setChoosingJob(false); setAdding(job); }} />}
      {adding && <AddModelModal group={group} job={adding} onClose={() => setAdding(null)} onAdded={async () => { setAdding(null); await load(); }} />}
      {renaming && <RenameGroupModal group={group} busy={busy === "rename"} onClose={() => setRenaming(false)} onRename={rename} />}
      {changingProvider && <ChangeProviderModal
        entry={changingProvider}
        onClose={() => setChangingProvider(null)}
        onChange={async (providerModelKey, providerAccountId) => {
          const updated = await updateEntry(changingProvider, { providerModelKey, providerAccountId });
          if (updated) setChangingProvider(null);
          return updated;
        }}
      />}
    </div>
  );
}

function RenameGroupModal({
  group,
  busy,
  onClose,
  onRename,
}: {
  group: GroupDetail;
  busy: boolean;
  onClose: () => void;
  onRename: (name: string) => Promise<void>;
}) {
  const translateInterface = usePointerTranslations();

  const [name, setName] = useState(group.name);
  return (
    <Modal title={translateInterface("Rename {value0}", { value0: group.name })} onClose={onClose}>
      <form className="form-stack" onSubmit={(event) => {
        event.preventDefault();
        const value = name.trim();
        if (value) void onRename(value);
      }}>
        <div className="field"><label htmlFor="rename-group">{translateInterface("Group name")}</label><input id="rename-group" maxLength={100} required value={name} onChange={(event) => setName(event.target.value)} /></div>
        <div className="dialog-actions"><button type="button" onClick={onClose}>{translateInterface("Cancel")}</button><button className="btn-primary" disabled={busy || !name.trim()}>{busy ? translateInterface("Saving…") : translateInterface("Save name")}</button></div>
      </form>
    </Modal>
  );
}

function ChangeProviderModal({
  entry,
  onClose,
  onChange,
}: {
  entry: GroupEntry;
  onClose: () => void;
  onChange: (providerModelKey: string, providerAccountId: string) => Promise<boolean>;
}) {
  const translateInterface = usePointerTranslations();
  const providerLabel = useProviderLabel();

  const [detail, setDetail] = useState<CatalogDetailResponse | null>(null);
  const initialChoice = entry.providerModelKey && entry.providerAccountId
    ? `${entry.providerModelKey}\u0000${entry.providerAccountId}`
    : "";
  const [routeChoice, setRouteChoice] = useState(initialChoice);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!entry.catalogEntityId) return;
    let cancelled = false;
    api.get<CatalogDetailResponse>(`/api/catalog/detail?slug=${encodeURIComponent(entry.catalogEntityId)}`)
      .then((result) => {
        if (!cancelled) setDetail(result);
      })
      .catch(() => {
        if (!cancelled) setError(translateInterface("Failed to load provider routes"));
      });
    return () => { cancelled = true; };
  }, [entry.catalogEntityId]);

  const available = (detail?.providers.filter((provider) => provider.available) ?? []).flatMap((provider) =>
    provider.accounts.map((account) => ({
      providerModelKey: provider.providerModelKey,
      providerAccountId: account.id,
      label: `${providerLabel(provider.providerName)}, ${account.nickname || account.id.slice(-6)}, ${provider.rawModelId}`,
    })),
  );
  return (
    <Modal title={translateInterface("Provider for {value0}", { value0: entry.modelName })} onClose={onClose}>
      {!detail && !error ? <p className="help" role="status">{translateInterface("Loading available providers…")}</p> : (
        <div className="field">
          <label htmlFor="change-entry-provider">{translateInterface("Provider")}</label>
          <select id="change-entry-provider" autoFocus value={routeChoice} onChange={(event) => setRouteChoice(event.target.value)}>
            <option value="">{translateInterface("Choose provider account")}</option>
            {available.map((route) => <option key={`${route.providerModelKey}:${route.providerAccountId}`} value={`${route.providerModelKey}\u0000${route.providerAccountId}`}>{route.label}</option>)}
          </select>
          <span className="help">{translateInterface("The same model through another provider or account. Its position and alias stay.")}</span>
        </div>
      )}
      {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
      {detail && available.length === 0 && <p className="help">{translateInterface("Add a provider offering this model before changing its route.")}</p>}
      <div className="dialog-actions"><button type="button" onClick={onClose}>{translateInterface("Cancel")}</button><button className="btn-primary" type="button" disabled={busy || !routeChoice || routeChoice === initialChoice} onClick={async () => {
        setBusy(true);
        setError("");
        try {
          const [providerModelKey, providerAccountId] = routeChoice.split("\u0000");
          const updated = await onChange(providerModelKey!, providerAccountId!);
          if (!updated) setError(translateInterface("The provider could not be changed. Review the group error and try again."));
        } catch {
          setError(translateInterface("Failed to change provider"));
        } finally {
          setBusy(false);
        }
      }}>{busy ? translateInterface("Updating…") : translateInterface("Update provider")}</button></div>
    </Modal>
  );
}
