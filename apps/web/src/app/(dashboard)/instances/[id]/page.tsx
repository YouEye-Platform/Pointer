"use client";
import { DetailSkeleton } from "@/components/LoadingSkeleton";
import { usePointerTranslations, usePointerFormats } from "@/lib/i18n";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { StatsResponse } from "@/lib/stats";
import { useModelKindLabel } from "@/components/ModelKindBadge";
import { appSettingsPage, type ManagedApplication } from "@/lib/app-address";
import { jumpTo } from "@/lib/jump";
import { jobLists, type ModelKind } from "@/lib/model-kind";
import { InstanceApiKeys } from "@/components/InstanceApiKeys";
import { Confidence, ConfirmDialog, EmptyState, Icon, PageHeader, Section, Stat, StateWord, Switch } from "@/components/ui";
import { useProviderLabel, useProviderPresets } from "@/lib/provider-names";
import { providerChoices, servedByLabel, type ProviderAccountRow } from "@/lib/provider-choices";

interface InstanceDetail { id: string; name: string; color: string; icon: string; modelGroupId: string | null; models: Array<{ id: string; modelId: string; providerId: string; providerName: string | null; providerAccountId?: string | null; providerAccountName?: string | null; alias: string | null; priority: number; enabled: boolean; source: string }>; groupEntries: Array<{ id: string; modelId: string; providerId: string; providerName: string | null; providerAccountId?: string | null; providerAccountName?: string | null; alias: string | null; position: number; enabled?: boolean; kinds?: ModelKind[] | null }>; managedApplication?: ManagedApplication | null; keys: Array<{ id: string; name: string; keyPreview: string; requestCount: number; revoked: boolean }> }
interface Group { id: string; name: string }
/** Why a model was not added or changed, in the person's language: the server's own plain sentence when it refused
 *  it (already added from that account or provider, not one of their active accounts, a name another model has),
 *  else the fallback ("Add failed", "Save failed"), so every sentence shown is one the page has translated. */
const MODEL_REFUSALS = new Set([
  "This model is already added from this account",
  "This model is already added from this provider",
  "Choose one of your active accounts of this provider",
  "Another model of this app already has this name",
]);
function modelRefusal(reason: unknown, translateInterface: (text: string) => string, fallback: string) {
  return reason instanceof ApiError && (reason.status === 400 || reason.status === 409) && MODEL_REFUSALS.has(reason.message)
    ? translateInterface(reason.message) : translateInterface(fallback);
}
/** How a direct model was added: typed in on this page, or switched on from a provider's models. */
const MODEL_SOURCES: Record<string, string> = { custom: "Added here", provider: "From the provider" };
export default function InstanceDetailPage() {
  const translateInterface = usePointerTranslations();
  const kindLabel = useModelKindLabel();
  const presets = useProviderPresets();
  const providerLabel = useProviderLabel();
  const [accounts, setAccounts] = useState<ProviderAccountRow[]>([]);
  const choices = useMemo(() => providerChoices(accounts, presets, translateInterface.locale, providerLabel), [accounts, presets, translateInterface.locale, providerLabel]);
  const format = usePointerFormats();
  const { metric } = format;

  const id = decodeURIComponent(String(useParams().id)); const [item, setItem] = useState<InstanceDetail | null>(null); const [groups, setGroups] = useState<Group[]>([]); const [stats, setStats] = useState<StatsResponse | null>(null); const [error, setError] = useState(""); const [modelId, setModelId] = useState(""); const [providerChoice, setProviderChoice] = useState("");
  const [removing, setRemoving] = useState<InstanceDetail["models"][number] | null>(null); const [removingBusy, setRemovingBusy] = useState(false);
  async function load() { try { const [detail, groupRows, performance, providerAccounts] = await Promise.all([api.get<InstanceDetail>(`/api/instances/${encodeURIComponent(id)}`), api.get<Group[]>("/api/groups"), api.get<StatsResponse>(`/api/stats/instance/${encodeURIComponent(id)}?days=30`), api.get<ProviderAccountRow[]>("/api/provider-accounts")]); setItem(detail); setGroups(groupRows); setStats(performance); setAccounts(providerAccounts); } catch { setError(translateInterface("Failed to load app")); } }
  useEffect(() => { load(); }, [id]);
  async function save() { if (!item) return; try { await api.put(`/api/instances/${encodeURIComponent(id)}`, { name: item.name, color: item.color, modelGroupId: item.modelGroupId }); await load(); } catch { setError(translateInterface("Save failed")); } }
  async function addModel(event: React.FormEvent) { event.preventDefault(); const chosen = choices.find((choice) => choice.value === providerChoice); if (!chosen) return; try { await api.post(`/api/instances/${encodeURIComponent(id)}/models`, { modelId, providerId: chosen.providerId, ...(chosen.providerAccountId ? { providerAccountId: chosen.providerAccountId } : {}), source: "custom" }); setModelId(""); setProviderChoice(""); setError(""); await load(); } catch (reason) { setError(modelRefusal(reason, translateInterface, "Add failed")); } }
  /** A refused change shows why, and a field that was edited goes back to what is stored (`restore`). */
  async function updateModel(model: InstanceDetail["models"][number], changes: Partial<InstanceDetail["models"][number]>, restore?: () => void) { try { await api.put(`/api/instances/${encodeURIComponent(id)}/models/${model.id}`, changes); setError(""); await load(); } catch (reason) { restore?.(); setError(modelRefusal(reason, translateInterface, "Save failed")); } }
  async function removeModel(model: InstanceDetail["models"][number]) { setRemovingBusy(true); try { await api.del(`/api/instances/${encodeURIComponent(id)}/models/${model.id}`); setRemoving(null); await load(); } catch { setRemoving(null); setError(translateInterface("Remove failed")); } finally { setRemovingBusy(false); } }
  if (!item) return error ? <div className="page"><PageHeader back={{ href: "/instances", label: translateInterface("Apps and keys") }} title={translateInterface("App")} /><EmptyState icon="key" title={error} actions={<button onClick={() => { setError(""); void load(); }}>{translateInterface("Retry")}</button>} /></div> : <DetailSkeleton label={translateInterface("Loading app")} kind="instance" />;
  const group = groups.find((row) => row.id === item.modelGroupId);
  const managed = item.managedApplication ?? null;
  const settingsPage = managed ? appSettingsPage(managed.appId) : null;
  const jobs = jobLists([...item.groupEntries].sort((a, b) => a.position - b.position));
  const usable = jobLists(item.groupEntries.filter((entry) => entry.enabled !== false)).map((job) => job.kind);
  return <div className="page">
    <PageHeader back={{ href: "/instances", label: translateInterface("Apps and keys") }}
      leading={<span className="swatch lg" style={{ background: item.color }} aria-hidden="true" />}
      title={item.name}
      meta={<span className="page-meta">{managed ? <span className="muted">{translateInterface("Connected by YouEye")}</span> : <code className="muted">{item.id}</code>}{group ? <span className="muted"><Icon name="layers" size={14} /> {group.name}</span> : <StateWord tone="warning">{translateInterface("No group")}</StateWord>}</span>}
      actions={<button onClick={(event) => jumpTo(event, "api-keys")}><Icon name="key" size={16} />{translateInterface("API keys")}</button>} />
    {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}

    <Section title={translateInterface("30-day performance")}>
      <div className="stats compact" role="group" aria-label={translateInterface("30-day performance")}>
        <Stat label={translateInterface("Requests")} value={format.number(stats?.sample.requests ?? 0)} note={<Confidence level={stats?.sample.confidence ?? "low"} />} />
        <Stat label={translateInterface("Latency p50")} value={metric(stats?.latency.p50 ?? null, " ms")} />
        <Stat label={translateInterface("TTFB p50")} value={metric(stats?.ttfb.p50 ?? null, " ms")} note={translateInterface("Time to the first words")} />
        <Stat label={translateInterface("Throughput")} value={metric(stats?.throughput.avg ?? null, " t/s")} />
      </div>
    </Section>

    <div className={managed ? "sections" : "two-col"}>
      <Section title={translateInterface("Settings")}>
        {managed ? <div className="form-stack">
          <p>{settingsPage ? translateInterface("YouEye connected {app} and looks after its key. Its model group and everything else is set in the app's settings.", {app: managed.displayName})
            : translateInterface("YouEye connected {app} and looks after its key. Change its model group in the app's settings in YouEye.", {app: managed.displayName})}</p>
          {settingsPage && <div className="form-actions"><a className="btn btn-primary" href={settingsPage}>{translateInterface("Open the app's settings")}</a></div>}
        </div> : <form className="form-stack settings-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <div className="field"><label htmlFor="instance-name">{translateInterface("Name")}</label><input id="instance-name" value={item.name} onChange={(event) => setItem({ ...item, name: event.target.value })} /></div>
          <div className="field"><label htmlFor="instance-group">{translateInterface("Model group")}</label><select id="instance-group" value={item.modelGroupId || ""} onChange={(event) => setItem({ ...item, modelGroupId: event.target.value || null })}><option value="">{translateInterface("No group")}</option>{groups.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select>
            <span className="help">{translateInterface("The models this app may use, in order.")}</span></div>
          <div className="field narrow"><label htmlFor="instance-color">{translateInterface("Color")}</label><input id="instance-color" className="color-input" type="color" value={item.color} onChange={(event) => setItem({ ...item, color: event.target.value })} />
            <span className="help">{translateInterface("Marks this app in charts and lists.")}</span></div>
          <div className="form-actions"><button className="btn-primary">{translateInterface("Save settings")}</button></div>
        </form>}
      </Section>

      <Section title={translateInterface("Models from its group")} description={group ? translateInterface("From {group}. Change them on the group's page.", {group: group.name}) : undefined}
        actions={group ? <Link className="btn btn-sm" href={`/groups/${encodeURIComponent(group.id)}`}>{translateInterface("Open group")}</Link> : undefined}>
        {jobs.length ? jobs.map((job) => <div className="job-models" key={job.kind}><h3>{kindLabel(job.kind)}</h3><ol className="list order-list">{job.entries.map((entry, index) => <li key={entry.id} className={entry.enabled === false ? "off" : undefined}><span className="pill-n">{index + 1}</span><span className="grow"><strong>{entry.alias || entry.modelId}</strong> <span className="muted">{entry.alias ? `${entry.modelId}, ` : ""}{servedByLabel(entry, accounts, providerLabel)}</span></span>{entry.enabled === false && <span className="muted">{translateInterface("Off")}</span>}</li>)}</ol></div>)
          : <p className="help">{translateInterface("Its group has no models yet.")}</p>}
      </Section>
    </div>

    {!managed && <Section title={translateInterface("Direct and provider models")} description={translateInterface("Models added to this app only, on top of its group.")}>
      <form className="inline-form" onSubmit={addModel}>
        <div className="field"><label htmlFor="direct-model">{translateInterface("Canonical or raw model ID")}</label><input id="direct-model" value={modelId} onChange={(event) => setModelId(event.target.value)} required /></div>
        <div className="field"><label htmlFor="direct-provider">{translateInterface("Provider")}</label><select id="direct-provider" value={providerChoice} onChange={(event) => setProviderChoice(event.target.value)} required disabled={choices.length === 0}>
          <option value="">{translateInterface("Choose provider")}</option>
          {choices.some((choice) => !choice.custom) && <optgroup label={translateInterface("Providers")}>{choices.filter((choice) => !choice.custom).map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</optgroup>}
          {choices.some((choice) => choice.custom) && <optgroup label={translateInterface("Custom endpoints")}>{choices.filter((choice) => choice.custom).map((choice) => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</optgroup>}
        </select></div>
        <button className="btn-primary" disabled={choices.length === 0}><Icon name="plus" size={16} />{translateInterface("Add model")}</button>
      </form>
      {choices.length === 0 && <p className="help"><Link href="/providers">{translateInterface("Add your first provider")}</Link></p>}
      {item.models.length === 0 ? <p className="help">{translateInterface("No direct models. The group's models are enough for most apps.")}</p> : <ul className="list">{item.models.map((model) => <li key={model.id} className={`entry-row direct ${model.enabled ? "" : "off"}`}>
        <span className="entry-main"><span className="entry-model"><strong>{model.modelId}</strong></span><span className="entry-provider"><span>{servedByLabel(model, accounts, providerLabel)}</span>{MODEL_SOURCES[model.source] && <span className="tag">{translateInterface(MODEL_SOURCES[model.source])}</span>}</span></span>
        <span className="entry-alias field"><label htmlFor={`direct-alias-${model.id}`}>{translateInterface("Alias")}</label><input id={`direct-alias-${model.id}`} placeholder={translateInterface("No alias")} maxLength={200} defaultValue={model.alias || ""} onBlur={(event) => { const input = event.currentTarget; void updateModel(model, { alias: input.value }, () => { input.value = model.alias || ""; }); }} /></span>
        <span className="entry-alias field narrow-num"><label htmlFor={`direct-priority-${model.id}`}>{translateInterface("Priority")}</label><input id={`direct-priority-${model.id}`} type="number" defaultValue={model.priority} onBlur={(event) => { const input = event.currentTarget; void updateModel(model, { priority: Number(input.value) }, () => { input.value = String(model.priority); }); }} /></span>
        <span className="entry-end">
          <Switch checked={model.enabled} hideLabel label={translateInterface("Enabled for {value0}", {value0: model.modelId})} onChange={(checked) => updateModel(model, { enabled: checked })} />
          <button className="icon-button danger" title={translateInterface("Remove")} aria-label={translateInterface("Remove {value0}", { value0: model.modelId })} onClick={() => setRemoving(model)}><Icon name="trash" size={16} /></button>
        </span>
      </li>)}</ul>}
    </Section>}

    <InstanceApiKeys instanceId={item.id} instanceName={item.name} jobs={usable} managed={Boolean(managed)} />
    {removing && <ConfirmDialog title={translateInterface("Remove {model}?", {model: removing.modelId})} confirmLabel={translateInterface("Remove")} busy={removingBusy} busyLabel={translateInterface("Removing…")} onCancel={() => setRemoving(null)} onConfirm={() => void removeModel(removing)}>
      <p>{translateInterface("{instance} can no longer ask for this model, unless its group offers it.", {instance: item.name})}</p>
    </ConfirmDialog>}
  </div>;
}
