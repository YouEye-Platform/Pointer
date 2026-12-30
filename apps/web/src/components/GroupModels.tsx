"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { IconAvatar } from "@/components/IconAvatar";
import { Modal } from "@/components/Modal";
import { useJobPurpose, useModelKindLabel } from "@/components/ModelKindBadge";
import { EmptyState, Icon, Section, StateWord, Switch } from "@/components/ui";
import { api } from "@/lib/api";
import type { CatalogListResponse, CatalogModel } from "@/lib/catalog";
import type { GroupDetail, GroupEntry } from "@/lib/groups";
import { usePointerFormats, usePointerTranslations } from "@/lib/i18n";
import { doesJob, firstChoice, jobsOf, type ModelKind } from "@/lib/model-kind";
import { useProviderLabel } from "@/lib/provider-names";
import { testPath } from "@/lib/test-model";

type EntryChanges = { alias?: string | null; enabled?: boolean; voice?: string | null };

/** One job of a group: its models in the order they are chosen. */
export function JobSection({ job, entries, icons, busy, onAdd, onMove, onUpdate, onRemove, onChangeProvider }: {
  job: ModelKind;
  entries: GroupEntry[];
  icons: ReadonlyMap<string, string>;
  busy: string;
  onAdd: () => void;
  onMove: (entryId: string, delta: -1 | 1) => Promise<void>;
  onUpdate: (entry: GroupEntry, changes: EntryChanges) => Promise<boolean>;
  onRemove: (entry: GroupEntry) => void;
  onChangeProvider: (entry: GroupEntry) => void;
}) {
  const translateInterface = usePointerTranslations();
  const kindLabel = useModelKindLabel();
  const purpose = useJobPurpose();
  const add = <button aria-label={translateInterface("Add a model for {job}", { job: kindLabel(job) })} onClick={onAdd}><Icon name="plus" size={16} />{translateInterface("Add model")}</button>;
  const chosen = firstChoice(entries, job)?.id;
  return <Section id={`job-${job}`} title={kindLabel(job)} description={purpose(job)} actions={entries.length > 0 ? add : undefined}>
    {entries.length === 0
      ? <EmptyState icon="box" title={translateInterface("No chat model yet")} actions={add}><p>{translateInterface("Most apps need one before they can use AI.")}</p></EmptyState>
      : <ol className="list entry-list">
        {entries.map((entry, index) => <EntryRow key={entry.id} job={job} entry={entry} index={index} last={index === entries.length - 1} first={entries.length > 1 && entry.id === chosen} icons={icons} busy={busy}
          onMove={onMove} onUpdate={onUpdate} onRemove={onRemove} onChangeProvider={onChangeProvider} />)}
      </ol>}
    {job === "chat" && entries.length > 0 && <details className="disclosure">
      <summary>{translateInterface("Automatic routing aliases")}<Icon name="chevron" size={16} /></summary>
      <p className="disclosure-body help">{translateInterface("the first enabled chat model receives big / opus / default, the second medium / sonnet / secondary, and the third small / haiku / utility. They are accepted by the gateway but not listed by the models API.")}</p>
    </details>}
  </Section>;
}

function EntryRow({ job, entry, index, first, last, icons, busy, onMove, onUpdate, onRemove, onChangeProvider }: {
  job: ModelKind;
  entry: GroupEntry;
  index: number;
  first: boolean;
  last: boolean;
  icons: ReadonlyMap<string, string>;
  busy: string;
  onMove: (entryId: string, delta: -1 | 1) => Promise<void>;
  onUpdate: (entry: GroupEntry, changes: EntryChanges) => Promise<boolean>;
  onRemove: (entry: GroupEntry) => void;
  onChangeProvider: (entry: GroupEntry) => void;
}) {
  const translateInterface = usePointerTranslations();
  const providerLabel = useProviderLabel();
  const kindLabel = useModelKindLabel();
  const format = usePointerFormats();
  const price = (value: string | null) => format.price(value == null ? null : Number(value));
  const others = jobsOf(entry).filter(kind => kind !== job);
  const able = doesJob(entry, job);
  // A model can be in two lists: its fields need a name of their own in each.
  const field = `${job}-${entry.id}`;
  return <li className={`entry-row ${entry.enabled ? "" : "off"}`}>
    <span className="entry-order">{!(index === 0 && last) && <>
      <button className="icon-button" aria-label={translateInterface("Move {value0} up", { value0: entry.modelName })} disabled={index === 0 || busy === "reorder"} onClick={() => void onMove(entry.id, -1)}><Icon name="up" size={16} /></button>
      <span className="pill-n" aria-hidden="true">{index + 1}</span>
      <button className="icon-button" aria-label={translateInterface("Move {value0} down", { value0: entry.modelName })} disabled={last || busy === "reorder"} onClick={() => void onMove(entry.id, 1)}><Icon name="down" size={16} /></button></>}
    </span>
    <span className="entry-main">
      <span className="entry-model"><IconAvatar iconKey={entry.modelIconKey} name={entry.modelName} size={24} /><strong>{entry.modelName}</strong>{entry.creator && <span className="muted">{entry.creator}</span>}
        {first && <StateWord tone="success">{translateInterface("First choice")}</StateWord>}
        {entry.needsReview && <span className="tag" data-tone="warning">{translateInterface("Needs review")}</span>}</span>
      <span className="entry-provider">
        <IconAvatar iconKey={entry.providerIconKey} src={icons.get(entry.providerId)} name={providerLabel(entry.providerName)} size={16} /><span>{providerLabel(entry.providerName)}</span><code title={entry.rawModelId}>{entry.rawModelId}</code>
        {!entry.providerAvailable && <StateWord tone="danger">{translateInterface("Provider not added")}</StateWord>}
        {!able && <StateWord tone="warning">{translateInterface("No longer does this job")}</StateWord>}
        {entry.catalogEntityId && <button className="btn-quiet btn-sm" disabled={busy === entry.id} onClick={() => onChangeProvider(entry)}>{translateInterface("Change provider")}</button>}
        {entry.providerAvailable && able && entry.providerAccountId && <Link className="btn btn-quiet btn-sm" aria-label={translateInterface("Test {model}", { model: entry.modelName })} href={testPath({ kind: job, model: entry.rawModelId, accountId: entry.providerAccountId })}>{translateInterface("Test")}</Link>}
      </span>
      <span className="entry-facts">
        {job === "chat" && <>{(entry.inputPrice != null || entry.outputPrice != null) && <span>{translateInterface("{input} in, {output} out", { input: price(entry.inputPrice), output: price(entry.outputPrice) })}</span>}
          {entry.contextWindow != null && <span>{translateInterface("{value} context", { value: format.tokens(entry.contextWindow) })}</span>}</>}
        {job === "chat" && entry.hiddenAliases.length > 0 && <span className="chips" title={translateInterface("Hidden routes")}>{entry.hiddenAliases.map((alias) => <span className="chip" key={alias}>{alias}</span>)}</span>}
        {others.length > 0 && <span>{translateInterface("Also in {jobs}", { jobs: new Intl.ListFormat(translateInterface.locale).format(others.map(kindLabel)) })}</span>}
        {job === "embedding" && entry.searchApps?.length ? <span>{translateInterface("Search in {apps} is built on it", { apps: new Intl.ListFormat(translateInterface.locale).format(entry.searchApps.map(app => app.name)) })}</span> : null}
      </span>
    </span>
    <span className="entry-alias">
      {job === "tts" && <VoiceField id={`voice-${field}`} entry={entry} disabled={busy === entry.id} onChange={(voice) => void onUpdate(entry, { voice })} />}
      <span className="field">
        <label htmlFor={`alias-${field}`}>{translateInterface("Alias")}</label>
        <SavedInput id={`alias-${field}`} placeholder={translateInterface("No alias")} saved={entry.alias} disabled={busy === entry.id} onSave={(alias) => void onUpdate(entry, { alias })} />
      </span>
    </span>
    <span className="entry-end">
      <Switch checked={entry.enabled} disabled={busy === entry.id} label={translateInterface("Enable {value0}", { value0: entry.modelName })} hideLabel onChange={(checked) => void onUpdate(entry, { enabled: checked })} />
      <button className="icon-button danger" disabled={busy === entry.id} title={translateInterface("Remove")} aria-label={translateInterface("Remove {value0}", { value0: entry.modelName })} onClick={() => onRemove(entry)}><Icon name="trash" size={16} /></button>
    </span>
  </li>;
}

/** A text that is saved when the person leaves it. It shows what is saved, also when that was changed elsewhere on the page. */
function SavedInput({ saved, onSave, ...input }: { id: string; placeholder: string; maxLength?: number; disabled: boolean; saved: string | null; onSave: (value: string | null) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const [shown, setShown] = useState(saved);
  if (shown !== saved) { setShown(saved); setTyped(null); }
  return <input {...input} value={typed ?? saved ?? ""} onChange={(event) => setTyped(event.target.value)} onBlur={() => {
    const value = typed === null ? saved : typed.trim() || null;
    if (value === saved) setTyped(null); else onSave(value);
  }} />;
}

/** The voice an app gets that asks for none the model has: from the provider's list, or by name when it gives none. */
function VoiceField({ id, entry, disabled, onChange }: { id: string; entry: GroupEntry; disabled: boolean; onChange: (voice: string | null) => void }) {
  const translateInterface = usePointerTranslations();
  const voices = entry.voices ?? [];
  const voice = entry.voice ?? "";
  return <span className="field">
    <label htmlFor={id}>{translateInterface("Voice")}</label>
    {voices.length > 0
      ? <select id={id} value={voice} disabled={disabled} onChange={(event) => onChange(event.target.value || null)}>
        <option value="">{translateInterface("The model's own")}</option>
        {voice && !voices.includes(voice) && <option value={voice}>{voice}</option>}
        {voices.map(name => <option key={name} value={name}>{name}</option>)}
      </select>
      : <SavedInput id={id} placeholder={translateInterface("The model's own")} maxLength={100} saved={entry.voice ?? null} disabled={disabled} onSave={onChange} />}
  </span>;
}

/** The jobs a group has no model for yet. */
export function AddJobModal({ jobs, onClose, onChoose }: { jobs: readonly ModelKind[]; onClose: () => void; onChoose: (job: ModelKind) => void }) {
  const translateInterface = usePointerTranslations();
  const kindLabel = useModelKindLabel();
  const purpose = useJobPurpose();
  return <Modal title={translateInterface("Add another job")} onClose={onClose}>
    <div className="choice-list">
      {jobs.map((job) => <button type="button" key={job} onClick={() => onChoose(job)}><span><strong>{kindLabel(job)}</strong><small>{purpose(job)}</small></span><Icon name="right" size={16} className="muted" /></button>)}
    </div>
  </Modal>;
}

/** Choose a model for one job of the group, then the provider it comes through. */
export function AddModelModal({ group, job, onClose, onAdded }: { group: GroupDetail; job: ModelKind; onClose: () => void; onAdded: () => Promise<void> }) {
  const translateInterface = usePointerTranslations();
  const providerLabel = useProviderLabel();
  const kindLabel = useModelKindLabel();

  const [search, setSearch] = useState("");
  // What is shown: a search and how many of its pages. Changed together, so that an answer never meets another search's list.
  const [asked, setAsked] = useState({ search: "", page: 1, attempt: 0 });
  const [models, setModels] = useState<CatalogModel[]>([]);
  const [total, setTotal] = useState(0);
  const [selected, setSelected] = useState<CatalogModel | null>(null);
  const [providerModelKey, setProviderModelKey] = useState("");
  const [providerAccountId, setProviderAccountId] = useState("");
  const [alias, setAlias] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const wanted = search.trim();
    if (wanted === asked.search) return;
    const timer = window.setTimeout(() => setAsked((current) => ({ ...current, search: wanted, page: 1 })), 250);
    return () => window.clearTimeout(timer);
  }, [search, asked.search]);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ availability: "available", sort: "recommended", order: "asc", page: String(asked.page), pageSize: "50", kind: job });
    if (asked.search) params.set("search", asked.search);
    setLoading(true);
    setError("");
    api.get<CatalogListResponse>(`/api/catalog?${params}`).then((result) => {
      if (cancelled) return;
      setModels((current) => asked.page === 1 ? result.items : [...current, ...result.items.filter((model) => !current.some((existing) => existing.id === model.id))]);
      setTotal(result.total);
    }).catch(() => {
      if (!cancelled) setError(translateInterface("Failed to load models"));
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [asked, job]);

  function choose(model: CatalogModel) {
    setSelected(model);
    const providers = model.providers.filter((provider) => provider.available);
    const accounts = providers.length === 1 ? providers[0].accounts : [];
    setProviderModelKey(providers.length === 1 ? providers[0].providerModelKey : "");
    setProviderAccountId(accounts.length === 1 ? accounts[0].id : "");
    setAlias("");
    setError("");
  }

  const routes = selected ? group.entries.filter((entry) => entry.catalogEntityId === selected.id) : [];
  // The very same route is one row of the group: it joins this list and keeps its name.
  const present = routes.find((entry) => entry.providerModelKey === providerModelKey && entry.providerAccountId === providerAccountId);
  const listed = Boolean(present && jobsOf(present).includes(job));
  const needsAlias = routes.length > 0 && !present;

  async function add() {
    if (!selected || !providerModelKey || !providerAccountId) return;
    setBusy(true);
    setError("");
    try {
      await api.post(`/api/groups/${encodeURIComponent(group.id)}/entries`, {
        catalogEntityId: selected.id, providerModelKey, providerAccountId, kind: job, ...(alias.trim() && !present ? { alias: alias.trim() } : {}),
      });
      await onAdded();
    } catch {
      setError(translateInterface("Failed to add model"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={selected ? translateInterface("Choose provider for {value0}", { value0: selected.name }) : translateInterface("Add a model for {job}", { job: kindLabel(job) })} onClose={onClose}>
      {!selected ? (
        <div className="form-stack">
          <div className="field"><label htmlFor="group-model-search">{translateInterface("Search available models")}</label><div className="search-input"><Icon name="search" /><input id="group-model-search" type="search" autoFocus value={search} onChange={(event) => setSearch(event.target.value)} placeholder={translateInterface("Model or creator name")} /></div>
            <span className="help">{translateInterface("Only models from your added providers are listed.")}</span></div>
          {error && <div className="notice danger" role="alert"><Icon name="fail" /><div><span>{error}</span><button className="btn-sm" type="button" onClick={() => setAsked((current) => ({ ...current, attempt: current.attempt + 1 }))}>{translateInterface("Retry")}</button></div></div>}
          <div className="choice-list" aria-busy={loading}>
            {models.length > 0 ? models.map((model) => {
              const lists = group.entries.filter((entry) => entry.catalogEntityId === model.id);
              return <button type="button" key={model.id} onClick={() => choose(model)}><IconAvatar iconKey={model.modelIconKey ?? model.creatorIconKey} name={model.name} /><span><strong>{model.name}</strong><small>{model.creator || translateInterface("Unknown creator")}, {translateInterface("Providers: {count}", { count: model.availableProviderCount })}</small></span>{lists.some((entry) => jobsOf(entry).includes(job)) ? <span className="tag">{translateInterface("Add another route")}</span> : <Icon name="right" size={16} className="muted" />}</button>;
            }) : loading ? <p className="help">{translateInterface("Loading models…")}</p>
              : !error && <p className="help">{asked.search ? translateInterface("No matching available models.") : translateInterface("None of your providers has a model for this job yet.")}</p>}
          </div>
          {models.length > 0 && models.length < total && <button type="button" disabled={loading} onClick={() => setAsked((current) => ({ ...current, page: current.page + 1 }))}>{loading ? translateInterface("Loading…") : translateInterface("Load more models")}</button>}
        </div>
      ) : (
        <div className="form-stack">
          <button className="btn-quiet btn-sm back-button" type="button" onClick={() => setSelected(null)}><Icon name="left" size={16} />{translateInterface("Back to models")}</button>
          <div className="field"><label htmlFor="group-model-provider">{translateInterface("Provider route")}</label><select id="group-model-provider" autoFocus value={providerModelKey} onChange={(event) => { const next = event.target.value; setProviderModelKey(next); const accounts = selected.providers.find((provider) => provider.providerModelKey === next)?.accounts ?? []; setProviderAccountId(accounts.length === 1 ? accounts[0].id : ""); }}><option value="">{translateInterface("Choose provider")}</option>{selected.providers.filter((provider) => provider.available).map((provider) => <option key={provider.providerModelKey} value={provider.providerModelKey}>{providerLabel(provider.providerName)}, {provider.rawModelId}</option>)}</select></div>
          {providerModelKey && <div className="field"><label htmlFor="group-model-account">{translateInterface("Account")}</label><select id="group-model-account" value={providerAccountId} onChange={(event) => setProviderAccountId(event.target.value)}><option value="">{translateInterface("Choose account")}</option>{(selected.providers.find((provider) => provider.providerModelKey === providerModelKey)?.accounts ?? []).map((account) => <option key={account.id} value={account.id}>{account.nickname || account.id.slice(-6)}</option>)}</select></div>}
          {listed ? <p className="help" role="status">{translateInterface("This model is already in the list through this provider.")}</p>
            : !present && <div className="field"><label htmlFor="group-model-alias">{translateInterface("Public alias")}{needsAlias ? translateInterface(" (required for another route)") : translateInterface(" (optional)")}</label><input id="group-model-alias" value={alias} onChange={(event) => setAlias(event.target.value)} required={needsAlias} placeholder={needsAlias ? translateInterface("A unique name for this {value0} route", { value0: selected.name }) : selected.name} />
              <span className="help">{translateInterface("Apps can ask for this model by its alias as well as its name.")}</span></div>}
          {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
          <div className="dialog-actions"><button type="button" onClick={onClose}>{translateInterface("Cancel")}</button><button type="button" className="btn-primary" disabled={!providerModelKey || !providerAccountId || listed || (needsAlias && !alias.trim()) || busy} onClick={add}>{busy ? translateInterface("Adding…") : translateInterface("Add to group")}</button></div>
        </div>
      )}
    </Modal>
  );
}
