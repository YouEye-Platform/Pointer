"use client";
import { DetailSkeleton } from "@/components/LoadingSkeleton";
import { usePointerTranslations, usePointerFormats } from "@/lib/i18n";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { StatsResponse } from "@/lib/stats";
import { appSettingsPage, type ManagedApplication } from "@/lib/app-address";
import { Banner, Confidence, ConfirmDialog, EmptyState, Icon, PageHeader, Section, Stat, StateWord } from "@/components/ui";
interface Key { id: string; name: string; keyPreview: string; instanceId: string; allowedModels: string[]; fallbackProviderId: string | null; lastUsed: string | null; requestCount: number; revoked: boolean; createdAt: string; purpose?: string }
interface Instance { id: string; name: string; managedApplication?: ManagedApplication | null }
export default function KeyDetailPage() {
  const translateInterface = usePointerTranslations();
  const format = usePointerFormats();
  const { metric } = format;

  const id = decodeURIComponent(String(useParams().id)); const [key, setKey] = useState<Key | null>(null); const [instances, setInstances] = useState<Instance[]>([]); const [stats, setStats] = useState<StatsResponse | null>(null); const [allowlist, setAllowlist] = useState(""); const [error, setError] = useState("");
  const [confirmRevoke, setConfirmRevoke] = useState(false); const [revokeBusy, setRevokeBusy] = useState(false);
  async function load() { try { const [detail, instanceRows, performance] = await Promise.all([api.get<Key>(`/api/keys/${id}`), api.get<Instance[]>("/api/instances"), api.get<StatsResponse>(`/api/stats/key/${id}?days=30`)]); setKey(detail); setInstances(instanceRows); setStats(performance); setAllowlist(detail.allowedModels.join("\n")); } catch { setError(translateInterface("Failed to load key")); } }
  useEffect(() => { load(); }, [id]);
  async function save() { if (!key) return; const allowedModels = allowlist.split(/\n|,/).map((value) => value.trim()).filter(Boolean); if (!allowedModels.length) return setError(translateInterface("At least one allowlist pattern is required.")); try { await api.put(`/api/keys/${id}`, { name: key.name, instanceId: key.instanceId, allowedModels, fallbackProviderId: key.fallbackProviderId || null }); await load(); } catch { setError(translateInterface("Save failed")); } }
  async function revoke() { setRevokeBusy(true); try { await api.del(`/api/keys/${id}`); setConfirmRevoke(false); await load(); } catch { setConfirmRevoke(false); setError(translateInterface("Revoke failed")); } finally { setRevokeBusy(false); } }
  if (!key) return error ? <div className="page"><PageHeader back={{ href: "/instances", label: translateInterface("Apps and keys") }} title={translateInterface("API key")} /><EmptyState icon="key" title={error} actions={<button onClick={() => { setError(""); void load(); }}>{translateInterface("Retry")}</button>} /></div> : <DetailSkeleton label={translateInterface("Loading key")} kind="key" />;
  const instance = instances.find((row) => row.id === key.instanceId);
  /** YouEye made the key and renews it: shown, never changed here. */
  const managed = instance?.managedApplication ?? null, fixed = key.revoked || Boolean(managed);
  const settingsPage = managed ? appSettingsPage(managed.appId) : null;
  return <div className="page">
    <PageHeader back={{ href: `/instances/${encodeURIComponent(key.instanceId)}`, label: translateInterface("Back to the app") }}
      leading={<span className="lead-icon" data-tone={key.revoked ? undefined : "primary"}><Icon name="key" /></span>}
      title={key.name}
      meta={<span className="page-meta">{key.revoked ? <StateWord tone="danger">{translateInterface("Revoked")}</StateWord> : <StateWord tone="success">{translateInterface("Active")}</StateWord>}<code className="muted">{key.keyPreview}</code>{instance && <span className="muted">{translateInterface("For {name}", {name: instance.name})}</span>}</span>} />
    {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
    {key.revoked && <Banner tone="danger" title={translateInterface("This key is revoked")}><p>{translateInterface("Requests with it are refused. Its history stays for your records. Make a new key on the app's page if it still needs one.")}</p></Banner>}

    <Section title={translateInterface("Status and performance")}>
      <div className="stats compact" role="group" aria-label={translateInterface("Status and performance")}>
        <Stat label={translateInterface("Requests")} value={format.number(key.requestCount)} />
        <Stat label={translateInterface("Last used")} value={key.lastUsed ? new Date(key.lastUsed).toLocaleDateString(translateInterface.locale) : translateInterface("Never")} note={key.lastUsed ? new Date(key.lastUsed).toLocaleTimeString(translateInterface.locale, { hour: "2-digit", minute: "2-digit" }) : undefined} />
        <Stat label={translateInterface("30-day samples")} value={format.number(stats?.sample.requests ?? 0)} note={<Confidence level={stats?.sample.confidence ?? "low"} />} />
        <Stat label={translateInterface("Latency p50")} value={metric(stats?.latency.p50 ?? null, " ms")} />
        <Stat label={translateInterface("Throughput")} value={metric(stats?.throughput.avg ?? null, " t/s")} />
      </div>
    </Section>

    <Section title={translateInterface("Routing policy")} description={translateInterface("Which app the key belongs to and which models it may ask for.")}>
      <form className="form-stack key-policy" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <div className="form-grid">
          <div className="field"><label htmlFor="key-name">{translateInterface("Name")}</label><input id="key-name" value={key.name} disabled={fixed} onChange={(event) => setKey({ ...key, name: event.target.value })} /></div>
          <div className="field"><label htmlFor="key-instance">{translateInterface("App")}</label><select id="key-instance" value={key.instanceId} disabled={fixed} onChange={(event) => setKey({ ...key, instanceId: event.target.value })}>{instances.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}</select></div>
        </div>
        <div className="field"><label htmlFor="key-models">{translateInterface("Allowed model patterns")}</label><textarea id="key-models" rows={5} value={allowlist} disabled={fixed} onChange={(event) => setAllowlist(event.target.value)} /><span className="help">{translateInterface("One exact ID or glob pattern per line. Use * for all models.")}</span></div>
        {managed ? <div className="form-stack"><p className="help">{translateInterface("YouEye made this key for {app} and renews it when needed.", {app: managed.displayName})}</p>
          {settingsPage && <div className="form-actions"><a className="btn" href={settingsPage}>{translateInterface("Open the app's settings")}</a></div>}</div>
          : <div className="form-actions"><button className="btn-primary" disabled={fixed}>{translateInterface("Save policy")}</button></div>}
      </form>
    </Section>

    {!fixed && <Section title={translateInterface("Revoke key")} description={translateInterface("Stop this key for good, for example if it was shared by mistake. The app needs a new key afterwards.")}
      actions={<button className="btn-danger" onClick={() => setConfirmRevoke(true)}>{translateInterface("Revoke key")}</button>} />}
    {confirmRevoke && <ConfirmDialog title={translateInterface("Revoke {name}?", {name: key.name})} confirmLabel={translateInterface("Revoke key")} busy={revokeBusy} busyLabel={translateInterface("Revoking…")} onCancel={() => setConfirmRevoke(false)} onConfirm={() => void revoke()}>
      <p>{translateInterface("This key for {app} will stop accepting requests immediately. Existing request history is kept.", {app: instance?.name ?? key.instanceId})}</p>
    </ConfirmDialog>}
  </div>;
}
