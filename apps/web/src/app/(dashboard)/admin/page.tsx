"use client";
import { CardsSkeleton, FormSkeleton } from "@/components/LoadingSkeleton";
import { usePointerTranslations, usePointerFormats } from "@/lib/i18n";
import { ConfirmDialog, EmptyState, Icon, PageHeader, Section, Stat, StateWord } from "@/components/ui";


import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/api";
import type { BenchmarkDescriptor, SourceState } from "@/lib/catalog";

interface Overview {
  counts: { users: number; providers: number; instances: number; apiKeys: number; usageRows: number };
  users: Array<{ id: string; name: string; email: string; role: string; createdAt: string }>;
  providers: Array<{ id: string; name: string; status: string; updatedAt: string }>;
}

interface Setting {
  key: string;
  value: string;
  updatedAt: string;
}

interface BenchmarkSource extends BenchmarkDescriptor {
  optionalCredential: boolean;
  hasCredential: boolean | null;
  state: SourceState | null;
}

interface BenchmarkSourcesResponse {
  contractVersion: "1";
  sources: BenchmarkSource[];
}

const COUNT_LABELS: Record<string, string> = { users: "Users", providers: "Providers", instances: "Instances", apiKeys: "API keys", usageRows: "Usage records" };
const SETTINGS = [
  { key: "source_refresh_hours", text: "Benchmark refresh (hours)", hint: "How often benchmark and model data is fetched again." },
  { key: "balance_refresh_minutes", text: "Balance check (minutes)", hint: "How often provider balances and quotas are read." },
  { key: "usage_retention_days", text: "Usage history (days)", hint: "How long request records are kept for the overview." },
  { key: "catalog_diagnostic_days", text: "Catalog diagnostics (days)", hint: "How long failed catalog runs are kept for checking." },
];
const PROVIDER_STATUS: Record<string, string> = { active: "Active", disabled: "Disabled" };
const ROLE: Record<string, string> = { admin: "Admin", user: "User" };
const SOURCE_STATUS: Record<string, string> = { ok: "Up to date", error: "Failed", syncing: "Syncing", disabled: "Off", never_synced: "Not synced yet" };

export default function AdminPage() {
  const translateInterface = usePointerTranslations();
  const format = usePointerFormats();
  const [confirmRemove, setConfirmRemove] = useState(false);

  const [overview, setOverview] = useState<Overview | null>(null);
  const [settings, setSettings] = useState<Record<string, string>>({});
  const [benchmarkSources, setBenchmarkSources] = useState<BenchmarkSource[]>([]);
  const [artificialAnalysisKey, setArtificialAnalysisKey] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [cleanup, setCleanup] = useState<unknown>(null);
  async function maintenance(run: boolean) {
    setBusy(true); setError("");
    try { setCleanup(run ? await api.post("/api/admin/catalog/cleanup") : await api.get("/api/admin/catalog/cleanup")); }
    catch (e) { setError(translateInterface("Maintenance failed")); }
    finally { setBusy(false); }
  }

  async function load() {
    try {
      const [summary, rows, benchmarkSourceResponse] = await Promise.all([
        api.get<Overview>("/api/admin/overview"),
        api.get<Setting[]>("/api/admin/settings"),
        api.get<BenchmarkSourcesResponse>("/api/admin/benchmark-sources"),
      ]);
      setOverview(summary);
      setSettings(Object.fromEntries(rows.map((row) => [row.key, row.value])));
      setBenchmarkSources(benchmarkSourceResponse.sources);
      setError("");
    } catch (reason) {
      setError(translateInterface("Admin data failed"));
    }
  }

  useEffect(() => { void load(); }, []);

  async function saveSettings() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await api.put("/api/admin/settings", { settings: Object.fromEntries(Object.entries(settings).filter(([,v])=>v!=="")) });
      setMessage(translateInterface("Settings saved."));
      await load();
    } catch (reason) {
      setError(translateInterface("Settings failed"));
    } finally {
      setBusy(false);
    }
  }

  async function saveArtificialAnalysisCredential() {
    const apiKey = artificialAnalysisKey;
    setArtificialAnalysisKey("");
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await api.put("/api/admin/benchmark-sources/artificial-analysis/credential", { apiKey });
      setMessage(translateInterface("Artificial Analysis enabled. The key was validated, encrypted, and the catalog was refreshed."));
      await load();
    } catch (reason) {
      setError(translateInterface("Artificial Analysis setup failed"));
    } finally {
      setBusy(false);
    }
  }

  async function removeArtificialAnalysisCredential() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await api.del("/api/admin/benchmark-sources/artificial-analysis/credential");
      setArtificialAnalysisKey("");
      setMessage(translateInterface("Artificial Analysis disabled. Its stored credential and active ranking evidence were removed."));
      await load();
    } catch (reason) {
      setError(translateInterface("Artificial Analysis removal failed"));
    } finally {
      setBusy(false);
    }
  }

  if (error && !overview) return <div className="page"><PageHeader title={translateInterface("Admin")} /><EmptyState icon="shield" title={error} actions={<button onClick={() => void load()}>{translateInterface("Retry")}</button>} /></div>;
  if (!overview) return <div className="page"><PageHeader title={translateInterface("Admin")} /><CardsSkeleton label={translateInterface("Loading admin overview")} count={4} className="stats" /><div className="two-col"><FormSkeleton label={translateInterface("Loading settings")} fields={4} /><FormSkeleton label={translateInterface("Loading benchmark sources")} /></div><FormSkeleton label={translateInterface("Loading catalog maintenance")} fields={1} /></div>;

  const artificialAnalysis = benchmarkSources.find((source) => source.id === "artificial-analysis");
  const sourceTone = (status?: string) => status === "ok" ? "success" as const : status === "error" ? "danger" as const : status === "syncing" ? "info" as const : undefined;

  return (
    <div className="page">
      <PageHeader title={translateInterface("Admin")} description={translateInterface("Global settings and benchmark sources. Credentials are write-only and are never returned to the browser.")}
        meta={<span className="page-meta"><StateWord icon="shield">{translateInterface("Restricted operations")}</StateWord></span>} />

      {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
      {message && <div className="notice success" role="status"><Icon name="ok" /><div>{message}</div></div>}

      <div className="stats" role="group" aria-label={translateInterface("Admin")}>
        {Object.entries(overview.counts).map(([key, value]) => <Stat key={key} label={COUNT_LABELS[key] ? translateInterface(COUNT_LABELS[key]) : key} value={format.number(value)} />)}
      </div>

      <div className="two-col">
        <Section title={translateInterface("Settings")} description={translateInterface("Leave a field empty to keep Pointer's default.")}>
          <form className="form-stack" onSubmit={(event) => { event.preventDefault(); void saveSettings(); }}>
            <div className="form-grid">
              {SETTINGS.map(({ key, text, hint }) => (
                <div className="field" key={key}>
                  <label htmlFor={`setting-${key}`}>{translateInterface(text)}</label>
                  <input id={`setting-${key}`} inputMode="numeric" value={settings[key] || ""} onChange={(event) => setSettings({ ...settings, [key]: event.target.value })} placeholder={translateInterface("Default")} />
                  <span className="help">{translateInterface(hint)}</span>
                </div>
              ))}
            </div>
            <div className="form-actions"><button className="btn-primary" disabled={busy}>{translateInterface("Save settings")}</button></div>
          </form>
        </Section>

        <Section title="Artificial Analysis" description={translateInterface("Optional benchmark source")}
          actions={artificialAnalysis?.hasCredential ? <StateWord tone="success">{translateInterface("Enabled")}</StateWord> : <StateWord>{translateInterface("Not configured")}</StateWord>}>
          <form className="form-stack" onSubmit={(event) => { event.preventDefault(); if (!busy && artificialAnalysisKey.trim().length >= 8) void saveArtificialAnalysisCredential(); }}>
            <p className="help">{translateInterface("Add a server-side API key to use Artificial Analysis as the preferred model order. Without it, Pointer automatically falls back to BenchLM and LMArena.")}</p>
            <div className="field">
              <label htmlFor="artificial-analysis-api-key">{translateInterface("Artificial Analysis API key")}</label>
              <input id="artificial-analysis-api-key" type="password" autoComplete="off" value={artificialAnalysisKey} onChange={(event) => setArtificialAnalysisKey(event.target.value)} placeholder={artificialAnalysis?.hasCredential ? translateInterface("Enter a replacement key") : translateInterface("Paste API key")} />
              <span className="help">{translateInterface("The free API is currently limited to 100 requests per key per day, is for internal use, and requires attribution; confirm your audience fits those terms. Pointer never returns this key to browser clients.")}</span>
            </div>
            <div className="form-actions">
              <button className="btn-primary" disabled={busy || artificialAnalysisKey.trim().length < 8}>{translateInterface("Save Artificial Analysis API key")}</button>
              {artificialAnalysis?.hasCredential && <button type="button" className="btn-quiet danger" disabled={busy} onClick={() => setConfirmRemove(true)}>{translateInterface("Remove Artificial Analysis API key")}</button>}
            </div>
          </form>
        </Section>
      </div>

      <Section title={translateInterface("Benchmark sources")} description={translateInterface("Automated ingestion")}>
        {benchmarkSources.length === 0 ? <p className="help">{translateInterface("No benchmark sources are configured.")}</p> : <ul className="list">
          {benchmarkSources.map((source) => (
            <li className="list-row wide" key={source.id} data-testid="benchmark-source" data-source-id={source.id}>
              <span className="row-lead"><span className="lead-icon"><Icon name="chart" /></span></span>
              <span className="row-main"><strong>{source.label}</strong><span className="row-sub">{source.description}</span></span>
              <span className="row-meta"><span>{translateInterface("{count} records", {count: source.state?.recordCount ?? 0})}</span><span>{source.license}</span></span>
              <span className="row-end"><StateWord tone={sourceTone(source.state?.status)}>{source.state?.status ? translateInterface(SOURCE_STATUS[source.state.status] ?? source.state.status) : translateInterface("Not synced yet")}</StateWord></span>
            </li>
          ))}
        </ul>}
      </Section>

      <Section title={translateInterface("Catalog maintenance")} description={translateInterface("Preserves active, rollback and in-progress generations. Retired generations are disposable; failed diagnostics default to seven days / fifty generations. Cleanup is bounded and retryable.")}
        actions={<><button disabled={busy} onClick={() => void maintenance(false)}><Icon name="refresh" size={16} />{translateInterface("Refresh cleanup status")}</button><button disabled={busy} onClick={() => void maintenance(true)}>{translateInterface("Run bounded cleanup")}</button></>}>
        {cleanup != null && <pre className="test-output">{JSON.stringify(cleanup, null, 2)}</pre>}
      </Section>

      <div className="two-col">
        <Section title={translateInterface("Provider status")}>
          {overview.providers.length === 0 ? <p className="help">{translateInterface("No providers yet.")}</p> : <ul className="list">{overview.providers.map((provider) => <li className="list-row no-lead" key={provider.id}><span className="row-main"><strong>{provider.name}</strong></span><span className="row-end"><StateWord tone={provider.status === "active" ? "success" : "danger"}>{translateInterface(PROVIDER_STATUS[provider.status] ?? provider.status)}</StateWord></span></li>)}</ul>}
        </Section>
        <Section title={translateInterface("Users")}>
          <div className="table-wrap"><table className="data stack"><thead><tr><th>{translateInterface("Name")}</th><th>{translateInterface("Email")}</th><th>{translateInterface("Role")}</th><th className="r">{translateInterface("Created")}</th></tr></thead><tbody>{overview.users.map((user) => <tr key={user.id}><td className="lead"><strong>{user.name}</strong></td><td data-label={translateInterface("Email")}>{user.email}</td><td data-label={translateInterface("Role")}><span className="tag">{translateInterface(ROLE[user.role] ?? user.role)}</span></td><td className="r" data-label={translateInterface("Created")}>{new Date(user.createdAt).toLocaleDateString(translateInterface.locale)}</td></tr>)}</tbody></table></div>
        </Section>
      </div>

      {confirmRemove && <ConfirmDialog title={translateInterface("Remove Artificial Analysis API key")} confirmLabel={translateInterface("Remove Artificial Analysis API key")} busy={busy} busyLabel={translateInterface("Removing…")} onCancel={() => setConfirmRemove(false)} onConfirm={() => void removeArtificialAnalysisCredential().then(() => setConfirmRemove(false))}>
        <p>{translateInterface("Its stored credential and ranking evidence are removed. Model order falls back to the other benchmark sources.")}</p>
      </ConfirmDialog>}
    </div>
  );
}
