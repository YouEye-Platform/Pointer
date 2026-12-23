"use client";
import { DetailSkeleton } from "@/components/LoadingSkeleton";
import { usePointerTranslations, usePointerFormats } from "@/lib/i18n";

import { GroupRouting } from "@/components/GroupRouting";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { IconAvatar } from "@/components/IconAvatar";
import { Modal } from "@/components/Modal";
import { ConfirmDialog, EmptyState, Icon, PageHeader, Section, StateWord, Switch } from "@/components/ui";
import { api } from "@/lib/api";
import { type CatalogDetailResponse, type CatalogListResponse, type CatalogModel } from "@/lib/catalog";
import type { GroupDetail, GroupEntry } from "@/lib/groups";
import { ModelKindBadge } from "@/components/ModelKindBadge";
import { kindOf, moveWithinSection, splitByKind } from "@/lib/model-kind";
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
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [changingProvider, setChangingProvider] = useState<GroupEntry | null>(null);
  const [busy, setBusy] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [removingEntry, setRemovingEntry] = useState<GroupEntry | null>(null);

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

  async function updateEntry(entry: GroupEntry, changes: { alias?: string | null; enabled?: boolean; providerModelKey?: string; providerAccountId?: string }) {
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

  async function removeEntry(entry: GroupEntry) {
    setBusy(entry.id);
    try {
      await api.del(`/api/groups/${encodeURIComponent(id)}/entries/${encodeURIComponent(entry.id)}`);
      setRemovingEntry(null);
      await load();
    } catch {
      setRemovingEntry(null);
      setError(translateInterface("Failed to remove model"));
    } finally {
      setBusy("");
    }
  }

  async function move(entryId: string, delta: -1 | 1) {
    if (!group) return;
    const ids = moveWithinSection(group.entries, entryId, delta);
    if (!ids) return;
    setBusy("reorder");
    try {
      await api.put(`/api/groups/${encodeURIComponent(id)}/entries/reorder`, { entryIds: ids });
      await load();
    } catch {
      setError(translateInterface("Failed to reorder models"));
      await load();
    } finally {
      setBusy("");
    }
  }

  const sections = splitByKind(group?.entries ?? []);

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
          <button className="btn-primary" onClick={() => setAdding(true)}><Icon name="plus" size={16} />{translateInterface("Add model")}</button>
          {!group.isDefault && <button disabled={busy === "default"} onClick={setDefault}><Icon name="star" size={16} />{translateInterface("Set as default")}</button>}
          <button disabled={busy === "rename"} onClick={() => setRenaming(true)}>{translateInterface("Rename")}</button>
          {!group.isDefault && <button className="icon-button danger" disabled={busy === "delete"} title={translateInterface("Delete group")} aria-label={translateInterface("Delete group")} onClick={() => setConfirmDelete(true)}><Icon name="trash" size={16} /></button>}
        </>} />
      {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}

      <Section title={translateInterface("Models, in the order Pointer tries them")} description={translateInterface("Apps ask for a model by its name or alias. Turn a model off to keep it here without offering it.")}>
        {group.entries.length === 0 ? (
          <EmptyState icon="box" title={translateInterface("No models in this group")} actions={<button className="btn-primary" onClick={() => setAdding(true)}><Icon name="plus" size={16} />{translateInterface("Add model")}</button>}>
            <p>{translateInterface("Add an available model to establish the first routing slot.")}</p>
          </EmptyState>
        ) : sections.chat.length > 0 && <EntryList icons={icons} entries={sections.chat} media={false} busy={busy} onMove={move} onUpdate={updateEntry} onRemove={setRemovingEntry} onChangeProvider={setChangingProvider} />}
        <details className="disclosure">
          <summary>{translateInterface("Automatic routing aliases")}<Icon name="chevron" size={16} /></summary>
          <p className="disclosure-body help">{translateInterface("the first enabled chat model receives big / opus / default, the second medium / sonnet / secondary, and the third small / haiku / utility. They are accepted by the gateway but not listed by the models API.")}</p>
        </details>
      </Section>

      {sections.media.length > 0 && <Section id="group-media" title={translateInterface("Image, speech and video models")} description={translateInterface("Apps call these through their own routes: /v1/images/generations, /v1/audio/transcriptions and /v1/videos. They never receive the routing aliases.")}>
        {sections.media.some(entry => kindOf(entry) === "tts") && <p className="help">{translateInterface("Text-to-speech models are listed here but no route serves them yet.")}</p>}
        <EntryList icons={icons} entries={sections.media} media busy={busy} onMove={move} onUpdate={updateEntry} onRemove={setRemovingEntry} onChangeProvider={setChangingProvider} />
      </Section>}

      <GroupRouting groupId={id} entries={sections.chat} />

      {confirmDelete && <ConfirmDialog title={translateInterface("Delete {name}?", {name: group.name})} confirmLabel={translateInterface("Delete group")} busy={busy === "delete"} busyLabel={translateInterface("Deleting…")} onCancel={() => setConfirmDelete(false)} onConfirm={() => void removeGroup()}>
        <p>{translateInterface("Its model list and routing choices are removed. Instances linked to it are left without a group until you link another.")}</p>
      </ConfirmDialog>}
      {removingEntry && <ConfirmDialog title={translateInterface("Remove {model}?", {model: removingEntry.modelName})} confirmLabel={translateInterface("Remove")} busy={busy === removingEntry.id} busyLabel={translateInterface("Removing…")} onCancel={() => setRemovingEntry(null)} onConfirm={() => void removeEntry(removingEntry)}>
        <p>{translateInterface("Apps using {group} can no longer ask for this model here. You can add it again later.", {group: group.name})}</p>
      </ConfirmDialog>}
      {adding && <AddModelModal group={group} onClose={() => setAdding(false)} onAdded={async () => { setAdding(false); await load(); }} />}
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

/** One section of a group's models (chat, or image, speech and video), in the order Pointer tries them. */
function EntryList({ icons, entries, media, busy, onMove, onUpdate, onRemove, onChangeProvider }: {
  icons: ReadonlyMap<string, string>;
  entries: GroupEntry[];
  media: boolean;
  busy: string;
  onMove: (entryId: string, delta: -1 | 1) => Promise<void>;
  onUpdate: (entry: GroupEntry, changes: { alias?: string | null; enabled?: boolean }) => Promise<boolean>;
  onRemove: (entry: GroupEntry) => void;
  onChangeProvider: (entry: GroupEntry) => void;
}) {
  const translateInterface = usePointerTranslations();
  const providerLabel = useProviderLabel();
  const format = usePointerFormats();
  return (
    <ol className="list entry-list">
      {entries.map((entry, index) => (
        <li key={entry.id} className={`entry-row ${entry.enabled ? "" : "off"}`}>
          <span className="entry-order">
            <button className="icon-button" aria-label={translateInterface("Move {value0} up", { value0: entry.modelName })} disabled={index === 0 || busy === "reorder"} onClick={() => void onMove(entry.id, -1)}><Icon name="up" size={16} /></button>
            <span className="pill-n" aria-hidden="true">{index + 1}</span>
            <button className="icon-button" aria-label={translateInterface("Move {value0} down", { value0: entry.modelName })} disabled={index === entries.length - 1 || busy === "reorder"} onClick={() => void onMove(entry.id, 1)}><Icon name="down" size={16} /></button>
          </span>
          <span className="entry-main">
            <span className="entry-model"><IconAvatar iconKey={entry.modelIconKey} name={entry.modelName} size={24} /><strong>{entry.modelName}</strong>{entry.creator && <span className="muted">{entry.creator}</span>}{entry.needsReview && <span className="tag" data-tone="warning">{translateInterface("Needs review")}</span>}</span>
            <span className="entry-provider">
              <IconAvatar iconKey={entry.providerIconKey} src={icons.get(entry.providerId)} name={providerLabel(entry.providerName)} size={16} /><span>{providerLabel(entry.providerName)}</span><code title={entry.rawModelId}>{entry.rawModelId}</code>
              {!entry.providerAvailable && <StateWord tone="danger">{translateInterface("Provider not added")}</StateWord>}
              {entry.catalogEntityId && <button className="btn-quiet btn-sm" disabled={busy === entry.id} onClick={() => onChangeProvider(entry)}>{translateInterface("Change provider")}</button>}
            </span>
            <span className="entry-facts">
              <span>{translateInterface("{input} in, {output} out", {input: format.price(entry.inputPrice == null ? null : Number(entry.inputPrice)), output: format.price(entry.outputPrice == null ? null : Number(entry.outputPrice))})}</span>
              <span>{translateInterface("{value} context", {value: format.tokens(entry.contextWindow)})}</span>
              {media ? <ModelKindBadge item={entry} /> : entry.hiddenAliases.length > 0 && <span className="chips" title={translateInterface("Hidden routes")}>{entry.hiddenAliases.map((alias) => <span className="chip" key={alias}>{alias}</span>)}</span>}
            </span>
          </span>
          <span className="entry-alias field">
            <label htmlFor={`alias-${entry.id}`}>{translateInterface("Alias")}</label>
            <input id={`alias-${entry.id}`} placeholder={translateInterface("No alias")} defaultValue={entry.alias ?? ""} disabled={busy === entry.id} onBlur={(event) => {
              const value = event.target.value.trim() || null;
              if (value !== entry.alias) void onUpdate(entry, { alias: value });
            }} />
          </span>
          <span className="entry-end">
            <Switch checked={entry.enabled} disabled={busy === entry.id} label={translateInterface("Enable {value0}", { value0: entry.modelName })} hideLabel onChange={(checked) => void onUpdate(entry, { enabled: checked })} />
            <button className="icon-button danger" disabled={busy === entry.id} title={translateInterface("Remove")} aria-label={translateInterface("Remove {value0}", { value0: entry.modelName })} onClick={() => onRemove(entry)}><Icon name="trash" size={16} /></button>
          </span>
        </li>
      ))}
    </ol>
  );
}

function AddModelModal({ group, onClose, onAdded }: { group: GroupDetail; onClose: () => void; onAdded: () => Promise<void> }) {
  const translateInterface = usePointerTranslations();
  const providerLabel = useProviderLabel();

  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [models, setModels] = useState<CatalogModel[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [reloadKey, setReloadKey] = useState(0);
  const [selected, setSelected] = useState<CatalogModel | null>(null);
  const [providerModelKey, setProviderModelKey] = useState("");
  const [providerAccountId, setProviderAccountId] = useState("");
  const [alias, setAlias] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
      setModels([]);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({
      availability: "available",
      sort: "recommended",
      order: "asc",
      page: String(page),
      pageSize: "50",
    });
    if (debouncedSearch) params.set("search", debouncedSearch);
    setLoading(true);
    setError("");
    api.get<CatalogListResponse>(`/api/catalog?${params}`).then((result) => {
      if (!cancelled) {
        setModels((current) => page === 1 ? result.items : [
          ...current,
          ...result.items.filter((model) => !current.some((existing) => existing.id === model.id)),
        ]);
        setTotal(result.total);
      }
    }).catch(() => {
      if (!cancelled) setError(translateInterface("Failed to load models"));
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [debouncedSearch, page, reloadKey]);

  function choose(model: CatalogModel) {
    setSelected(model);
    const providers = model.providers.filter((provider) => provider.available);
    setProviderModelKey(providers.length === 1 ? providers[0].providerModelKey : "");
    const accounts = providers.length === 1 ? providers[0].accounts : [];
    setProviderAccountId(accounts.length === 1 ? accounts[0].id : "");
    setAlias("");
    setError("");
  }

  async function add() {
    if (!selected || !providerModelKey || !providerAccountId) return;
    setBusy(true);
    setError("");
    try {
      await api.post(`/api/groups/${encodeURIComponent(group.id)}/entries`, {
        catalogEntityId: selected.id,
        providerModelKey,
        providerAccountId,
        ...(alias.trim() ? { alias: alias.trim() } : {}),
      });
      await onAdded();
    } catch {
      setError(translateInterface("Failed to add model"));
    } finally {
      setBusy(false);
    }
  }

  const duplicateCanonical = selected ? group.entries.some((entry) => entry.catalogEntityId === selected.id) : false;
  return (
    <Modal title={selected ? translateInterface("Choose provider for {value0}", { value0: selected.name }) : translateInterface("Add model")} onClose={onClose}>
      {!selected ? (
        <div className="form-stack">
          <div className="field"><label htmlFor="group-model-search">{translateInterface("Search available models")}</label><div className="search-input"><Icon name="search" /><input id="group-model-search" type="search" autoFocus value={search} onChange={(event) => setSearch(event.target.value)} placeholder={translateInterface("Model or creator name")} /></div>
            <span className="help">{translateInterface("Only models from your added providers are listed.")}</span></div>
          {error && <div className="notice danger" role="alert"><Icon name="fail" /><div><span>{error}</span><button className="btn-sm" type="button" onClick={() => setReloadKey((value) => value + 1)}>{translateInterface("Retry")}</button></div></div>}
          <div className="choice-list" aria-busy={loading}>
            {loading && models.length === 0 ? <p className="help">{translateInterface("Loading models…")}</p> : models.length === 0 ? <p className="help">{translateInterface("No matching available models.")}</p> : models.map((model) => {
              const added = group.entries.some((entry) => entry.catalogEntityId === model.id);
              return <button type="button" key={model.id} onClick={() => choose(model)}><IconAvatar iconKey={model.modelIconKey ?? model.creatorIconKey} name={model.name} /><span><strong>{model.name}</strong> <ModelKindBadge item={model} /><small>{model.creator || translateInterface("Unknown creator")}, {translateInterface("Providers: {count}", {count: model.availableProviderCount})}</small></span>{added ? <span className="tag">{translateInterface("Add another route")}</span> : <Icon name="right" size={16} className="muted" />}</button>;
            })}
          </div>
          {models.length < total && <button type="button" disabled={loading} onClick={() => setPage((value) => value + 1)}>{loading ? translateInterface("Loading…") : translateInterface("Load more models")}</button>}
        </div>
      ) : (
        <div className="form-stack">
          <button className="btn-quiet btn-sm back-button" type="button" onClick={() => { setSelected(null); setProviderModelKey(""); setProviderAccountId(""); setAlias(""); }}><Icon name="left" size={16} />{translateInterface("Back to models")}</button>
          <div className="field"><label htmlFor="group-model-provider">{translateInterface("Provider route")}</label><select id="group-model-provider" autoFocus value={providerModelKey} onChange={(event) => { const next = event.target.value; setProviderModelKey(next); const accounts = selected.providers.find((provider) => provider.providerModelKey === next)?.accounts ?? []; setProviderAccountId(accounts.length === 1 ? accounts[0].id : ""); }}><option value="">{translateInterface("Choose provider")}</option>{selected.providers.filter((provider) => provider.available).map((provider) => <option key={provider.providerModelKey} value={provider.providerModelKey}>{providerLabel(provider.providerName)}, {provider.rawModelId}</option>)}</select></div>
          {providerModelKey && <div className="field"><label htmlFor="group-model-account">{translateInterface("Account")}</label><select id="group-model-account" value={providerAccountId} onChange={(event) => setProviderAccountId(event.target.value)}><option value="">{translateInterface("Choose account")}</option>{(selected.providers.find((provider) => provider.providerModelKey === providerModelKey)?.accounts ?? []).map((account) => <option key={account.id} value={account.id}>{account.nickname || account.id.slice(-6)}</option>)}</select></div>}
          <div className="field"><label htmlFor="group-model-alias">{translateInterface("Public alias")}{duplicateCanonical ? translateInterface(" (required for another route)") : translateInterface(" (optional)")}</label><input id="group-model-alias" value={alias} onChange={(event) => setAlias(event.target.value)} required={duplicateCanonical} placeholder={duplicateCanonical ? translateInterface("A unique name for this {value0} route", { value0: selected.name }) : selected.name} />
            <span className="help">{translateInterface("Apps can ask for this model by its alias as well as its name.")}</span></div>
          {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
          <div className="dialog-actions"><button type="button" onClick={onClose}>{translateInterface("Cancel")}</button><button type="button" className="btn-primary" disabled={!providerModelKey || !providerAccountId || (duplicateCanonical && !alias.trim()) || busy} onClick={add}>{busy ? translateInterface("Adding…") : translateInterface("Add to group")}</button></div>
        </div>
      )}
    </Modal>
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
