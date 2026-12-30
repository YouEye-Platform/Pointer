"use client";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { modelLabel } from "@pointer/contracts/model-label";
import { useJobPurpose, useModelKindLabel } from "@/components/ModelKindBadge";
import { Modal } from "@/components/Modal";
import { Banner, EmptyState, Icon, Section } from "@/components/ui";
import { api } from "@/lib/api";
import type { CatalogListResponse } from "@/lib/catalog";
import { syncConnectedCatalog } from "@/lib/catalog-sync";
import type { GroupDetail } from "@/lib/groups";
import { usePointerTranslations } from "@/lib/i18n";
import { testPath } from "@/lib/test-model";
import { JOB_ORDER, jobsOf, typeCounts, type ModelKind } from "@/lib/model-kind";

type AccountModel = { providerModelKey: string; rawModelId: string; name: string | null; kinds: ModelKind[]; kindsCorrected?: boolean };
/** A provider's connection as the catalogue holds it: what each model does, and which jobs the connection can be used for. */
export type Connection = { id: string; providerId: string; servedKinds: readonly ModelKind[]; models: AccountModel[] };
type EngineModel = { id: string; namespaced: string; displayName?: string; displayNameSource?: string };

/** The connection's models with their types; null while there is none (an app that never ran, a list not read yet). */
export async function readConnection(provider: string): Promise<Connection | null> {
  const accounts = await api.get<Array<{ id: string; engineProvider?: string | null }>>("/api/provider-accounts");
  const account = accounts.find(row => row.engineProvider === provider);
  return account ? api.get<Connection>(`/api/provider-accounts/${encodeURIComponent(account.id)}`) : null;
}

/** "12 Chat, 3 Images", in the interface's language. */
export function useTypeSummary() {
  const translateInterface = usePointerTranslations();
  const kindLabel = useModelKindLabel();
  return (models: readonly Pick<AccountModel, "kinds">[]) => new Intl.ListFormat(translateInterface.locale, { style: "long", type: "unit" })
    .format(typeCounts(models).map(({ kind, count }) => `${kindLabel(kind)} ${new Intl.NumberFormat(translateInterface.locale).format(count)}`));
}

const SHOWN = 8;
/** Everything the provider offers, by type. What cannot be used through this connection is greyed, with the reason. */
export function ProviderModels({ connection, engineModels, onChanged, onChooseDefaults }: {
  /** Undefined while it is read. */
  connection: Connection | null | undefined; engineModels: readonly EngineModel[]; onChanged: () => Promise<void>; onChooseDefaults: () => void;
}) {
  const translateInterface = usePointerTranslations();
  const kindLabel = useModelKindLabel();
  const number = (value: number) => new Intl.NumberFormat(translateInterface.locale).format(value);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<readonly ModelKind[]>([]);
  const [changing, setChanging] = useState<{ model: AccountModel; label: string } | null>(null);

  const models = useMemo(() => {
    const known = new Map(engineModels.map(model => [model.id, model]));
    if (!connection?.models.length) return engineModels.map(model => ({ key: model.namespaced, id: model.id, label: modelLabel(model), kinds: ["chat"] as ModelKind[], model: null }));
    return connection.models.map(model => {
      const engine = known.get(model.rawModelId);
      return { key: model.providerModelKey, id: model.rawModelId, kinds: model.kinds, model,
        label: engine ? modelLabel(engine) : model.name || model.rawModelId };
    });
  }, [connection, engineModels]);
  const served = connection?.servedKinds;
  const usable = (kinds: readonly ModelKind[]) => !served || kinds.some(kind => served.includes(kind));
  const wanted = search.trim().toLowerCase();
  const matches = models.filter(model => !wanted || `${model.label} ${model.id}`.toLowerCase().includes(wanted));
  const sections = JOB_ORDER.map(kind => ({ kind, rows: matches.filter(model => model.kinds[0] === kind) })).filter(section => section.rows.length > 0);
  const only = served?.map(kindLabel).join(", ");

  return <Section id="models" title={translateInterface("Models")} description={translateInterface("Everything this provider offers, by type. Apps can use the models in their group.")}
    actions={<>
      {connection && models.some(model => usable(model.kinds)) && <button type="button" onClick={onChooseDefaults}>{translateInterface("Choose defaults")}</button>}
      <Link className="btn btn-quiet" href="/models">{translateInterface("Open model catalog")}</Link></>}>
    {connection === undefined ? <p className="help" role="status">{translateInterface("Loading models…")}</p> : <>
    {models.length > SHOWN && <div className="search-input"><Icon name="search" /><label className="sr-only" htmlFor="provider-model-search">{translateInterface("Find a model")}</label><input id="provider-model-search" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder={translateInterface("Find a model")} /></div>}
    {matches.length === 0 ? <EmptyState icon="box" title={translateInterface("No models found")}><p>{wanted ? translateInterface("No model matches your search.") : translateInterface("No models found. Refresh models or check this provider's account.")}</p></EmptyState>
      : <div className="model-types">{sections.map(({ kind, rows }) => {
        const blocked = !usable([kind]);
        const shown = wanted || expanded.includes(kind) || rows.length <= SHOWN + 2 ? rows : rows.slice(0, SHOWN);
        return <section key={kind} aria-labelledby={`type-${kind}`} className="model-type">
          <h3 id={`type-${kind}`}>{kindLabel(kind)} <span className="muted num">{number(rows.length)}</span></h3>
          {blocked && <p className="help model-type-note"><Icon name="info" size={16} />{translateInterface("Not usable here: Pointer can use this connection only for {jobs}.", { jobs: only ?? "" })}</p>}
          <ul className="list model-rows">{shown.map(row => {
            const also = row.kinds.slice(1).map(kindLabel).join(", ");
            return <li key={row.key}><div className={`list-row no-lead ${usable(row.kinds) ? "" : "off"}`}>
              <span className="row-main"><strong>{row.label}</strong>{row.label !== row.id && <span className="row-sub mono">{row.id}</span>}{(also || row.model?.kindsCorrected) && <span className="row-sub">{[also && translateInterface("Also: {jobs}", { jobs: also }), row.model?.kindsCorrected && translateInterface("Type set by you")].filter(Boolean).join("; ")}</span>}</span>
              {row.model && connection && <span className="row-end">{usable(row.kinds) && <Link className="btn btn-quiet btn-sm" aria-label={translateInterface("Test {model}", { model: row.label })} href={testPath({ kind: row.kinds.find(job => !served || served.includes(job)) ?? kind, model: row.id, accountId: connection.id })}>{translateInterface("Test")}</Link>}<button type="button" className="btn-quiet btn-sm" aria-label={translateInterface("Change the type of {model}", { model: row.label })} onClick={() => setChanging({ model: row.model!, label: row.label })}>{translateInterface("Change type")}</button></span>}
            </div></li>;
          })}</ul>
          {shown.length < rows.length && <button type="button" className="btn-quiet btn-sm model-type-more" onClick={() => setExpanded(list => [...list, kind])}><Icon name="chevron" size={16} />{translateInterface("Show all {count}", { count: number(rows.length) })}</button>}
        </section>;
      })}</div>}
    </>}
    {changing && connection && <ChangeTypeModal accountId={connection.id} model={changing.model} label={changing.label} onClose={() => setChanging(null)} onSaved={async () => { setChanging(null); await onChanged(); }} />}
  </Section>;
}

/** Say what a model does when the provider or the catalogues have it wrong. It holds until it is set back. */
function ChangeTypeModal({ accountId, model, label, onClose, onSaved }: { accountId: string; model: AccountModel; label: string; onClose: () => void; onSaved: () => Promise<void> }) {
  const translateInterface = usePointerTranslations();
  const kindLabel = useModelKindLabel();
  const purpose = useJobPurpose();
  const [main, setMain] = useState<ModelKind>(model.kinds[0] ?? "chat");
  const [also, setAlso] = useState<readonly ModelKind[]>(model.kinds.slice(1));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(kinds: ModelKind[] | null) {
    setBusy(true); setError("");
    try {
      await api.put(`/api/provider-accounts/${encodeURIComponent(accountId)}/model-kinds`, { providerModelKey: model.providerModelKey, kinds });
      await onSaved();
    } catch { setError(translateInterface("The change could not finish.")); setBusy(false); }
  }
  return <Modal title={translateInterface("What does {model} do?", { model: label })} onClose={() => { if (!busy) onClose(); }}>
    <form className="form-stack" onSubmit={event => { event.preventDefault(); void save([main, ...JOB_ORDER.filter(kind => kind !== main && also.includes(kind))]); }}>
      <div className="field"><label htmlFor="model-type">{translateInterface("Type")}</label>
        <select id="model-type" value={main} disabled={busy} onChange={event => setMain(event.target.value as ModelKind)}>{JOB_ORDER.map(kind => <option key={kind} value={kind}>{kindLabel(kind)}</option>)}</select>
        <span className="help">{purpose(main)}</span></div>
      <fieldset className="type-extras"><legend>{translateInterface("It can also do")}</legend>
        {JOB_ORDER.filter(kind => kind !== main).map(kind => <label className="check" key={kind}><input type="checkbox" disabled={busy} checked={also.includes(kind)} onChange={event => setAlso(list => event.target.checked ? [...list, kind] : list.filter(row => row !== kind))} /><span>{kindLabel(kind)}</span></label>)}
      </fieldset>
      <p className="help">{translateInterface("Apps then find it under this type. Your groups keep the models they have.")}</p>
      {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
      <div className="dialog-actions">
        {model.kindsCorrected && <button type="button" className="btn-quiet" disabled={busy} onClick={() => void save(null)}>{translateInterface("Use what the provider says")}</button>}
        <button type="button" disabled={busy} onClick={onClose}>{translateInterface("Cancel")}</button>
        <button className="btn-primary" disabled={busy}>{busy ? translateInterface("Saving…") : translateInterface("Save")}</button>
      </div>
    </form>
  </Modal>;
}

/** What a provider brought, right after it was connected, with the one next step. */
export function Arrived({ name, models, onChoose, onDismiss }: { name: string; models: readonly Pick<AccountModel, "kinds">[]; onChoose?: () => void; onDismiss: () => void }) {
  const translateInterface = usePointerTranslations();
  const summary = useTypeSummary();
  const any = models.length > 0;
  return <Banner tone="success" headingId="arrived" title={translateInterface("{provider} is connected", { provider: name })}
    actions={<>{onChoose && <button type="button" className="btn-primary" onClick={onChoose}>{translateInterface("Choose defaults")}</button>}<button type="button" onClick={onDismiss}>{onChoose ? translateInterface("Not now") : translateInterface("Close")}</button></>}>
    {any ? <><p>{translateInterface("Models it brought: {models}.", { models: summary(models) })}</p>
      <p>{onChoose ? translateInterface("Apps use a model once it is in their group. Choose which of these your apps use first.") : translateInterface("Apps use a model once it is in their group.")}</p></>
      : <p>{translateInterface("It lists no models yet. Refresh models in a moment, or add one by its ID under Advanced.")}</p>}
  </Banner>;
}

type Choice = { value: string; label: string; catalogEntityId: string; providerModelKey: string; name: string };
type Job = { kind: ModelKind; now: string | null; choices: Choice[] };

/** For each type the provider brings: keep what the default group has, or put one of its models first. */
export function ChooseDefaultsModal({ name, connection, onClose, onSaved }: { name: string; connection: Connection; onClose: () => void; onSaved: (group: GroupDetail, count: number) => void }) {
  const translateInterface = usePointerTranslations();
  const kindLabel = useModelKindLabel();
  const [group, setGroup] = useState<GroupDetail | null>(null);
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [chosen, setChosen] = useState<Partial<Record<ModelKind, string>>>({});
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const { id: accountId, providerId, models, servedKinds } = connection;

  useEffect(() => {
    let live = true;
    setError(""); setJobs(null);
    void (async () => {
      // A model just found is offered only once the catalogue has it.
      await syncConnectedCatalog().catch(() => undefined);
      const wanted = JOB_ORDER.filter(kind => servedKinds.includes(kind) && models.some(model => model.kinds.includes(kind)));
      const [target, ...lists] = await Promise.all([api.get<GroupDetail>("/api/groups/default"),
        ...wanted.map(kind => api.get<CatalogListResponse>(`/api/catalog?${new URLSearchParams({ availability: "available", provider: providerId, kind, sort: "recommended", pageSize: "200" })}`))]);
      if (!live) return;
      const rows = wanted.map((kind, index): Job => ({ kind,
        now: target.entries.find(entry => entry.enabled && jobsOf(entry).includes(kind))?.modelName ?? null,
        choices: lists[index]!.items.flatMap(model => model.providers.filter(route => route.accounts.some(account => account.id === accountId)).map(route => ({
          value: route.providerModelKey, label: model.providers.filter(other => other.providerId === providerId).length > 1 ? `${model.name} (${route.rawModelId})` : model.name,
          catalogEntityId: model.id, providerModelKey: route.providerModelKey, name: model.name }))) })).filter(job => job.choices.length > 0);
      // An empty job gets a suggestion, but only a model made for it: an extra ability is never switched on by itself.
      setChosen(Object.fromEntries(rows.filter(job => !job.now).map(job => [job.kind, job.choices.find(choice =>
        models.find(model => model.providerModelKey === choice.providerModelKey)?.kinds[0] === job.kind)?.value ?? ""])));
      setGroup(target); setJobs(rows);
    })().catch(() => { if (live) setError(translateInterface("Failed to load models")); });
    return () => { live = false; };
  }, [accountId, providerId, models, servedKinds, attempt, translateInterface]);

  async function save() {
    if (!group || !jobs) return;
    setBusy(true); setError("");
    const path = `/api/groups/${encodeURIComponent(group.id)}`;
    let count = 0;
    try {
      for (const job of jobs) {
        const choice = job.choices.find(row => row.value === chosen[job.kind]);
        if (!choice) continue;
        const before = (await api.get<GroupDetail>(path)).entries;
        const mine = (entry: GroupDetail["entries"][number]) => entry.providerModelKey === choice.providerModelKey && entry.providerAccountId === accountId;
        if (!before.some(entry => mine(entry) && jobsOf(entry).includes(job.kind))) {
          // The same model through another provider needs a name of its own in the group.
          const taken = !before.some(mine) && before.some(entry => entry.catalogEntityId === choice.catalogEntityId);
          await api.post(`${path}/entries`, { catalogEntityId: choice.catalogEntityId, providerModelKey: choice.providerModelKey, providerAccountId: accountId, kind: job.kind,
            ...(taken ? { alias: `${choice.name} (${name})` } : {}) });
        }
        const list = (await api.get<GroupDetail>(path)).entries.filter(entry => jobsOf(entry).includes(job.kind));
        const entry = list.find(mine);
        if (entry && !entry.enabled) await api.put(`${path}/entries/${encodeURIComponent(entry.id)}`, { enabled: true });
        if (entry && list[0] !== entry) await api.put(`${path}/entries/reorder`, { kind: job.kind, entryIds: [entry.id, ...list.filter(row => row !== entry).map(row => row.id)] });
        count++;
      }
      onSaved(group, count);
    } catch { setError(translateInterface("Not everything could be saved. Open the group to see what it has now.")); setBusy(false); }
  }

  return <Modal title={translateInterface("Choose defaults")} onClose={() => { if (!busy) onClose(); }}>
    <form className="form-stack" onSubmit={event => { event.preventDefault(); void save(); }}>
      <p className="help">{group ? translateInterface("The model you choose is asked first in {group}, the group new apps get.", { group: group.name }) : translateInterface("Loading models…")}</p>
      {jobs?.map(job => <div className="field" key={job.kind}><label htmlFor={`default-${job.kind}`}>{kindLabel(job.kind)}</label>
        <select id={`default-${job.kind}`} value={chosen[job.kind] ?? ""} disabled={busy} onChange={event => setChosen(current => ({ ...current, [job.kind]: event.target.value }))}>
          <option value="">{job.now ? translateInterface("Keep {model}", { model: job.now }) : translateInterface("None")}</option>
          {job.choices.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}
        </select>
        {job.kind === "embedding" && job.now && <span className="help">{translateInterface("Apps that already search with a model keep it.")}</span>}</div>)}
      {jobs?.length === 0 && <p className="help">{translateInterface("None of its models can be used here yet.")}</p>}
      {error && <div className="notice danger" role="alert"><Icon name="fail" /><div><span>{error}</span>{!jobs && <button type="button" className="btn-sm" onClick={() => setAttempt(value => value + 1)}>{translateInterface("Retry")}</button>}</div></div>}
      <div className="dialog-actions"><button type="button" disabled={busy} onClick={onClose}>{translateInterface("Cancel")}</button>
        <button className="btn-primary" disabled={busy || !jobs?.some(job => chosen[job.kind])}>{busy ? translateInterface("Saving…") : translateInterface("Save defaults")}</button></div>
    </form>
  </Modal>;
}
