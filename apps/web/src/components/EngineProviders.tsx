"use client";
import { CardsSkeleton, FormSkeleton } from "@/components/LoadingSkeleton";
import { usePointerTranslations } from "@/lib/i18n";


import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { ProviderOperations } from "./ProviderOperations";
import { ProviderSettings } from "./ProviderSettings";
import { ProviderModelControls } from "./ProviderModelControls";
import { Arrived, ChooseDefaultsModal, ProviderModels, readConnection, type Connection } from "./ProviderModels";
import { ProviderAccounts } from "./ProviderAccounts";
import { AddFromFile, SaveAsFile } from "./ProviderFile";
import { IconAvatar } from "@/components/IconAvatar";
import { Modal } from "@/components/Modal";
import { inventory, type Preset, type Inventory } from "@/lib/provider-inventory";
import { jumpTo } from "@/lib/jump";
import { keyPageLink, webLink } from "@/lib/web-link";
import { connectionFix, connectionTone } from "@/lib/provider-state";
import { Banner, EmptyState, Icon, PageHeader, Section, StateWord } from "./ui";

type Login = { url: string; deviceCode?: string; instructions?: string };

const providerName = (preset: Preset) => preset.oauthProvider || preset.id;
/** How a provider is connected, in the words of its connect step. */
const WAYS: Array<{ heading: string; hint: string; match: (preset: Preset) => boolean }> = [
  { heading: "Sign in with your account", hint: "Sign in on the provider's website instead of pasting a key.", match: preset => preset.auth === "oauth" },
  { heading: "Connect with an API key", hint: "Paste a key from the provider's website.", match: preset => preset.auth !== "oauth" && preset.auth !== "local" && preset.id !== "custom" },
  { heading: "On your network", hint: "A model server in your home, or any compatible endpoint.", match: preset => preset.auth === "local" || preset.id === "custom" },
];
const wayOf = (preset: Preset) => preset.auth === "oauth" ? "Signed-in account" : preset.auth === "local" ? "Local endpoint" : preset.id === "custom" ? "Custom endpoint" : "API key";

/** API-key providers most households start with; the rest are one press away. */
const COMMON_KEY_PROVIDERS = new Set(["openai-apikey", "anthropic-apikey", "google", "mistral", "openrouter", "deepseek", "groq", "azure-openai"]);

/** A provider that was just connected from another page: its own page says what it brought. */
let justConnected: string | null = null;

/** Providers grouped by how they connect, as a compact list of names; each one opens its page. */
function ProviderChoices({ presets, connected, query, onChoose, onAddFile }: { presets: Preset[]; connected: (preset: Preset) => boolean; query: string; onChoose?: () => void; onAddFile?: () => void }) {
  const translateInterface = usePointerTranslations();
  const number = (value: number) => new Intl.NumberFormat(translateInterface.locale).format(value);
  const [expanded, setExpanded] = useState<string[]>([]);
  const searching = Boolean(query.trim());
  // A provider an app brings comes with the app: it is never one to add here.
  const matches = presets.filter(row => !row.app && `${row.label} ${row.id}`.toLowerCase().includes(query.trim().toLowerCase()));
  if (!matches.length) return <p role="status" className="muted">{translateInterface("No providers match your search.")}</p>;
  return <div className="provider-ways">{WAYS.map(way => {
    const rows = matches.filter(way.match).sort((a, b) => a.label.localeCompare(b.label));
    if (!rows.length) return null;
    const common = rows.filter(row => COMMON_KEY_PROVIDERS.has(row.id) || connected(row));
    const short = !searching && !expanded.includes(way.heading) && common.length > 0 && rows.length > common.length + 3;
    const shown = short ? common : rows;
    return <section key={way.heading} className="provider-way" aria-label={translateInterface(way.heading)}>
      <div className="provider-way-head"><h3>{translateInterface(way.heading)}</h3><p className="help">{translateInterface(way.hint)}</p></div>
      <div className="choice-grid">{shown.map(preset => <Link key={preset.id} className="choice" href={`/providers/${encodeURIComponent(preset.id)}`} onClick={onChoose}>
        <IconAvatar iconKey={preset.id} name={preset.label} size={24} />
        <span><strong>{preset.label}</strong>{connected(preset) && <small>{translateInterface("Connected")}</small>}</span>
      </Link>)}
        {way.heading === "On your network" && onAddFile && <button type="button" className="choice" onClick={onAddFile}>
          <Icon name="file-up" size={24} />
          <span><strong>{translateInterface("Add from a file")}</strong><small>{translateInterface("A provider file (.yaml or .json)")}</small></span>
        </button>}</div>
      {short && <button type="button" className="btn-quiet btn-sm provider-way-more" onClick={() => setExpanded(list => [...list, way.heading])}><Icon name="chevron" size={16} />{translateInterface("Show all {count}", {count: number(rows.length)})}</button>}
    </section>;
  })}</div>;
}

/** What is wrong with a connection, and what that means for the apps. */
function attentionTitle(translateInterface: (text: string, values?: Record<string, string>) => string, provider: string, label?: string) {
  return label === "Sign-in required" ? translateInterface("Sign in again to use {provider}", { provider })
    : label === "Key refused" ? translateInterface("{provider} refuses its key", { provider })
    : label === "Out of credit" ? translateInterface("{provider} is out of credit", { provider })
    : translateInterface("{provider} needs attention", { provider });
}
function attentionText(translateInterface: (text: string) => string, label?: string) {
  return label === "Key refused" ? translateInterface("Your apps get no answers from it until you add a key that works. Requests use the next model in their group.")
    : label === "Out of credit" ? translateInterface("Add credit on the provider's website. This message goes away with its next answer. Until then, requests use the next model in their group.")
    : translateInterface("Its models are unavailable to your apps until then. Requests use the next model in their group.");
}

export function Providers() {
  const translateInterface = usePointerTranslations();
  const number = (value: number) => new Intl.NumberFormat(translateInterface.locale).format(value);

  const router = useRouter();
  const [data, setData] = useState<Inventory | null>(null);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addSearch, setAddSearch] = useState("");
  const [fromFile, setFromFile] = useState(false);
  const load = useCallback(async () => { setError(""); setData(await inventory()); }, []);
  useEffect(() => { void load().catch(() => setError(translateInterface("The request could not finish. Try again."))); }, [load, translateInterface]);
  async function refresh() {
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await api.post<{ models: number; catalogWarning?: string }>("/api/connections/sync", {});
      setNotice(result.catalogWarning ? translateInterface("Models refreshed with a catalog warning: {details}", {details: result.catalogWarning}) : translateInterface("Provider routes refreshed: {count}. Add models to groups to use them in your apps.", {count: number(result.models)}));
      await load();
    } catch { setError(translateInterface("The request could not finish. Try again.")); } finally { setBusy(false); }
  }
  const connected = (preset: Preset) => data?.providers.find(row => row.name === providerName(preset));
  const configured = data?.presets.filter(row => row.id !== "custom" && connected(row)?.connection?.setup) ?? [];
  const choices = configured.filter(row => `${row.label} ${row.id}`.toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => a.label.localeCompare(b.label));
  const labelOf = (preset: Preset) => connected(preset)?.connection?.label;
  const attention = configured.filter(row => connectionTone(labelOf(row)) === "warning");
  const first = attention[0];
  const firstFix = first ? connectionFix(labelOf(first)) : undefined;
  const openAdd = () => { setAddSearch(""); setAdding(true); };
  const openFile = () => { setAdding(false); setNotice(""); setFromFile(true); };
  const reload = () => void load().catch(() => setError(translateInterface("The request could not finish. Try again.")));

  return <div className="page providers">
    <PageHeader title={translateInterface("Providers")} description={translateInterface("Connect a provider, then add its models to groups for your apps.")}
      actions={configured.length > 0 && <><button type="button" disabled={busy || !data} onClick={() => void refresh()}><Icon name="refresh" size={16} />{busy ? translateInterface("Refreshing models…") : translateInterface("Refresh models")}</button>
        <button type="button" className="btn-primary" disabled={!data} onClick={openAdd}><Icon name="plus" size={16} />{translateInterface("Add a provider")}</button></>} />
    {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}{!data && <button type="button" className="btn-sm" onClick={() => void load().catch(() => setError(translateInterface("The request could not finish. Try again.")))}>{translateInterface("Retry loading providers")}</button>}</div></div>}
    {notice && <div className="notice success" role="status"><Icon name="ok" /><div>{notice}</div></div>}
    {first && <Banner title={attention.length > 1 ? translateInterface("Some providers need attention") : attentionTitle(translateInterface, first.label, labelOf(first))}
      actions={<Link className="btn btn-primary" href={`/providers/${encodeURIComponent(first.id)}`}>{firstFix ? attention.length > 1 ? translateInterface("{action}: {provider}", {action: translateInterface(firstFix), provider: first.label}) : translateInterface(firstFix) : translateInterface("Open {provider}", {provider: first.label})}</Link>}>
      <p>{attention.length > 1 ? translateInterface("{providers}: open each one to see what it needs. Until then, requests use the next model in their group.", {providers: attention.map(row => row.label).join(", ")}) : attentionText(translateInterface, labelOf(first))}</p>
    </Banner>}

    {!data ? !error && <CardsSkeleton label={translateInterface("Loading providers")} count={3} className="stack" />
      : configured.length === 0
        ? <Section id="choose" title={translateInterface("Connect your first provider")} description={translateInterface("A provider is where the AI models run: a service you have an API key for, or a model server on your network.")}>
            <div className="search-input provider-search"><Icon name="search" /><label className="sr-only" htmlFor="first-provider-search">{translateInterface("Find a provider")}</label><input id="first-provider-search" type="search" value={addSearch} onChange={event => setAddSearch(event.target.value)} placeholder={translateInterface("Search providers")} /></div>
            <ProviderChoices presets={data.presets} connected={() => false} query={addSearch} onAddFile={openFile} />
          </Section>
        : <Section id="connected" title={translateInterface("Connected providers")} description={translateInterface("{count} providers, {models} discovered models. Open one to manage its accounts, models and prices.", {count: configured.length, models: data.models.length})}>
            {configured.length > 5 && <div className="search-input"><Icon name="search" /><label className="sr-only" htmlFor="provider-search">{translateInterface("Find a provider")}</label><input id="provider-search" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder={translateInterface("Find a provider")} /></div>}
            {choices.length === 0 ? <p className="muted" role="status">{translateInterface("Try a different provider name.")}</p> :
            <ul className="list">{choices.map(preset => {
              const row = connected(preset);
              const label = row?.connection?.label ?? "Sign-in required";
              const fix = connectionFix(label);
              const count = data.models.filter(model => model.provider === providerName(preset)).length;
              return <li key={preset.id}><Link className="list-row wide" href={`/providers/${encodeURIComponent(preset.id)}`}>
                <span className="row-lead"><IconAvatar iconKey={preset.app ? undefined : preset.id} src={preset.app?.icon} name={preset.label} size={28} /></span>
                <span className="row-main"><strong>{preset.label}</strong><span className="row-sub">{preset.app ? translateInterface("From the {app} app", {app: preset.app.name}) : translateInterface(wayOf(preset))}{row?.baseUrl && preset.auth === "local" ? <>, <span className="mono">{row.baseUrl}</span></> : null}</span></span>
                <span className="row-meta"><StateWord tone={connectionTone(label)}>{translateInterface(label)}</StateWord><span>{translateInterface("{count} discovered models", {count})}</span></span>
                {fix ? <span className="row-end"><span className="btn btn-sm">{translateInterface(fix)}</span></span> : <Icon name="right" className="row-chevron" />}
              </Link></li>;
            })}</ul>}
          </Section>}

    {adding && <Modal title={translateInterface("Add a provider")} onClose={() => setAdding(false)}>
      <div className="form-stack">
        <p className="muted">{translateInterface("Choose how you want to connect. Your existing accounts are kept.")}</p>
        <div className="search-input"><Icon name="search" /><label className="sr-only" htmlFor="add-provider-search">{translateInterface("Find a provider")}</label><input id="add-provider-search" type="search" value={addSearch} onChange={event => setAddSearch(event.target.value)} placeholder={translateInterface("Search providers")} /></div>
        {data && <ProviderChoices presets={data.presets} connected={preset => Boolean(connected(preset)?.connection?.setup)} query={addSearch} onChoose={() => setAdding(false)} onAddFile={openFile} />}
      </div>
    </Modal>}
    {fromFile && data && <AddFromFile existing={new Set(data.providers.map(row => row.name))} onClose={() => { setFromFile(false); reload(); }}
      onAdded={(count, added) => { setFromFile(false);
        // One provider: its own page says what it brought.
        if (added.length === 1) { justConnected = added[0]!; router.push(`/providers/${encodeURIComponent(added[0]!)}`); return; } setNotice(translateInterface("{count} providers added from the file. Add their models to groups to use them in your apps.", {count})); reload(); }} />}
  </div>;
}

export function ProviderDetail({ id }: { id: string }) {
  const translateInterface = usePointerTranslations();

  const router = useRouter();
  const [data, setData] = useState<Inventory | null>(null);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState(""); const [notice, setNotice] = useState(""); const [busy, setBusy] = useState("");
  const [key, setKey] = useState(""); const [label, setLabel] = useState(""); const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState(""); const [adapter, setAdapter] = useState("openai-chat");
  const [privateNetwork, setPrivateNetwork] = useState(false); const [videoJobs, setVideoJobs] = useState(false);
  const [flow, setFlow] = useState<Login | null>(null); const [code, setCode] = useState("");
  const [saving, setSaving] = useState(false);
  const [connection, setConnection] = useState<Connection | null>(); const [arrived, setArrived] = useState(false); const [choosing, setChoosing] = useState(false);
  const preset = data?.presets.find(row => row.id === id);
  const provider = preset ? providerName(preset) : id;
  const current = data?.providers.find(row => row.name === provider);
  const auth = preset?.auth ?? "key";
  const fromApp = current?.app;
  const signIn = auth === "oauth";
  const load = useCallback(async () => {
    setError(""); const next = await inventory(); setData(next);
    const chosen = next.presets.find(row => row.id === id);
    if (!chosen) return;
    // Without it the engine's own list is shown, as chat models.
    setConnection(await readConnection(providerName(chosen)).catch(() => null));
    if (justConnected === providerName(chosen)) { justConnected = null; setArrived(true); }
    setRevision(value => value + 1);
  }, [id]);
  useEffect(() => { void load().catch(() => setError(translateInterface("The request could not finish. Try again."))); }, [load, translateInterface]);
  useEffect(() => { setEndpoint(current?.baseUrl || preset?.baseUrl || ""); setAdapter(current?.adapter || preset?.adapter || "openai-chat"); }, [current?.baseUrl, current?.adapter, preset?.baseUrl, preset?.adapter]);
  /** `first`: the provider was only just connected; what it brought is said in its own banner. */
  const refresh = useCallback(async (first?: boolean) => {
    const result = await api.post<{ models: number; catalogWarning?: string }>("/api/connections/sync", {});
    setNotice(result.catalogWarning ? translateInterface("Models refreshed with a catalog warning: {details}", {details: result.catalogWarning}) : first === true ? "" : translateInterface("Models refreshed. Add them to groups to use them in your apps."));
    await load();
  }, [load, translateInterface]);
  async function perform(action: string, task: () => Promise<void>) {
    if (busy) return;
    setBusy(action); setError(""); setNotice("");
    try { await task(); } catch { setError(translateInterface("The request could not finish. Try again.")); } finally { setBusy(""); }
  }
  const connectedBefore = Boolean(current);
  useEffect(() => {
    if (!flow) return;
    let cancelled = false; let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const status = await api.get<{ status?: string; done?: boolean; error?: string }>(`/api/connections/oauth/status?provider=${encodeURIComponent(provider)}`);
        if (cancelled) return;
        if (status.error || ["error", "expired", "cancelled"].includes(status.status || "")) {
          setError(translateInterface("Sign-in expired. Start again to continue.")); setFlow(null); return;
        }
        if (status.done || status.status === "done") { setFlow(null); if (!connectedBefore) justConnected = provider; await refresh(!connectedBefore); return; }
      } catch { if (!cancelled) setError(translateInterface("The request could not finish. Try again.")); }
      if (!cancelled) timer = setTimeout(poll, 2500);
    };
    void poll(); return () => { cancelled = true; clearTimeout(timer); };
  }, [flow, provider, refresh, connectedBefore, translateInterface]);
  async function connectKey(event: React.FormEvent) {
    event.preventDefault();
    await perform("save", async () => {
      const target = id === "custom" ? name.trim() : provider;
      if (!target) throw new Error("Name this provider.");
      if (current) {
        if (!key.trim()) throw new Error("Enter an API key to add to this provider.");
        await api.post("/api/connections/providers/keys", { name: target, key: key.trim(), label: label.trim() || undefined });
      } else {
        await api.post("/api/connections/providers", { name: target, provider: {
          ...preset?.provider, adapter, baseUrl: endpoint.trim(), allowPrivateNetwork: privateNetwork,
          responsesPath: preset?.responsesPath, chatCompletionsPath: preset?.chatCompletionsPath, defaultModel: preset?.defaultModel,
          ...(key.trim() ? { apiKey: key.trim() } : {}),
          ...(id === "custom" && videoJobs ? { videoApi: "openai" } : {}),
        } });
      }
      setKey(""); setLabel("");
      if (!current) justConnected = target;
      await refresh(!current);
      if (id === "custom") router.push(`/providers/${encodeURIComponent(target)}`);
    });
  }
  const startSignIn = () => void perform("login", async () => {
    setFlow(await api.post<Login>("/api/connections/oauth/login", { provider, addAccount: true, openBrowser: false }));
  });
  const allModels = data?.models.filter(row => row.provider === provider) ?? [];
  const stateLabel = current?.connection?.setup ? current.connection.label : undefined;
  const fix = connectionFix(stateLabel);
  const keyOptional = Boolean(preset?.keyOptional || auth === "local" || id === "custom");
  const signInUnavailable = auth === "oauth" && !data?.oauth.includes(provider);

  const signInFlow = <div className="connect-flow">
    <ol className="connect-steps">
      <li className={!flow ? "current" : "done"}><span className="step-mark" aria-hidden="true">{flow ? <Icon name="check" size={14} /> : 1}</span><strong>{translateInterface("Start sign-in")}</strong><span>{translateInterface("Pointer asks the provider for a sign-in page.")}</span>
        {!flow && <button type="button" className="btn-primary" disabled={Boolean(busy) || signInUnavailable} onClick={startSignIn}>{busy === "login" ? translateInterface("Starting sign-in…") : current ? translateInterface("Add another account") : translateInterface("Connect account")}</button>}</li>
      <li className={flow ? "current" : ""}><span className="step-mark" aria-hidden="true">2</span><strong>{translateInterface("Approve with the provider")}</strong><span>{translateInterface("Open the page, sign in, and allow access.")}</span>
        {flow && <div className="connect-step-body">
          {flow.deviceCode && <><span className="help">{translateInterface("Enter this code on the provider's page:")}</span><strong className="device-code">{flow.deviceCode}</strong></>}
          {webLink(flow.url) && <a className="btn btn-primary" href={webLink(flow.url)} target="_blank" rel="noreferrer"><Icon name="ext" size={16} />{translateInterface("Open sign-in page")}</a>}
          {flow.instructions && <p className="help">{flow.instructions}</p>}
        </div>}</li>
      <li className={flow && !flow.deviceCode ? "current" : ""}><span className="step-mark" aria-hidden="true">3</span><strong>{flow?.deviceCode ? translateInterface("Pointer finishes by itself") : translateInterface("Paste what the provider shows")}</strong><span>{flow?.deviceCode ? translateInterface("This page updates once the provider confirms.") : translateInterface("After approving, copy the address or code you land on and paste it here.")}</span>
        {flow && !flow.deviceCode && <form className="inline-form" onSubmit={event => { event.preventDefault(); void perform("code", async () => {
          await api.post("/api/connections/oauth/login/code", { provider, input: code }); setCode("");
        }); }}><div className="field"><label htmlFor="signin-code">{translateInterface("Redirect URL or authorization code")}</label><input id="signin-code" value={code} onChange={event => setCode(event.target.value)} autoComplete="off" required /></div><button className="btn-primary" disabled={Boolean(busy)}>{translateInterface("Complete sign-in")}</button></form>}</li>
    </ol>
    {flow && <p role="status" className="help"><Icon name="pending" size={16} className="inline-icon" />{translateInterface("Finish signing in with the provider.")} <button type="button" className="btn-quiet btn-sm" disabled={Boolean(busy)} onClick={() => void perform("cancel", async () => {
      await api.post("/api/connections/oauth/login/cancel", { provider }); setFlow(null); setCode("");
    })}>{translateInterface("Cancel sign-in")}</button></p>}
    {signInUnavailable && <p className="help">{translateInterface("This provider's sign-in is not available through the installed engine's supported management interface.")}</p>}
  </div>;

  const endpointFirst = id === "custom" || auth === "local" || !preset?.baseUrl;
  const endpointPart = preset && !current && <details className="disclosure" open={endpointFirst || undefined}>
      <summary>{translateInterface("Endpoint")} <span className="muted mono">{endpoint}</span><Icon name="chevron" size={16} /></summary>
      <div className="disclosure-body">
        {preset.baseUrlChoices?.length ? <div className="field"><label htmlFor="endpoint-option">{translateInterface("Endpoint option")}</label><select id="endpoint-option" value={endpoint} onChange={event => setEndpoint(event.target.value)}><option value={endpoint}>{translateInterface("Current endpoint")}</option>{preset.baseUrlChoices.filter(row => row.baseUrl).map(row => <option key={row.id} value={row.baseUrl}>{row.label}</option>)}</select></div> : null}
        <div className="field"><label htmlFor="endpoint-url">{translateInterface("Endpoint URL")}</label><input id="endpoint-url" type="url" value={endpoint} onChange={event => setEndpoint(event.target.value)} required placeholder="https://your-provider.example/v1" /></div>
        {id === "custom" && <div className="field"><label htmlFor="endpoint-api">{translateInterface("Compatible API")}</label><select id="endpoint-api" value={adapter} onChange={event => setAdapter(event.target.value)}><option value="openai-chat">OpenAI Chat Completions</option><option value="openai-responses">OpenAI Responses</option><option value="anthropic">Anthropic Messages</option></select></div>}
        <label className="check"><input type="checkbox" checked={privateNetwork} onChange={event => setPrivateNetwork(event.target.checked)} /><span>{translateInterface("Allow an endpoint on a private network")}<small>{translateInterface("Needed for a model server in your home network.")}</small></span></label>
        {id === "custom" && <label className="check"><input type="checkbox" checked={videoJobs} onChange={event => setVideoJobs(event.target.checked)} /><span>{translateInterface("This endpoint makes videos through the OpenAI Videos API (/v1/videos)")}</span></label>}
      </div>
    </details>;
  const keyForm = preset && <form className={current ? "form-stack connect-form" : "panel form-stack connect-form"} id="connect" onSubmit={connectKey}>
    {!current && <div className="panel-head"><div><h3>{translateInterface("Connect {provider}", {provider: preset.label})}</h3><p>{auth === "local" ? translateInterface("Check the address of your model server, then connect.") : translateInterface("Paste a key from the provider's website, then connect.")}</p></div></div>}
    {id === "custom" && <div className="field"><label htmlFor="provider-name">{translateInterface("Provider name")}</label><input id="provider-name" value={name} onChange={event => setName(event.target.value)} pattern="[A-Za-z0-9._-]+" required /><span className="help">{translateInterface("Letters, numbers, dots, dashes and underscores. Apps see it in model names.")}</span></div>}
    {endpointFirst && endpointPart}
    <div className="field"><label htmlFor="provider-key">{keyOptional ? translateInterface("API key (if required)") : translateInterface("API key")}</label><input id="provider-key" type="password" autoComplete="off" value={key} onChange={event => setKey(event.target.value)} required={Boolean(current) || !keyOptional} />
      <span className="help">{translateInterface("Stored by Pointer and never shown again.")} {keyPageLink(preset.dashboardUrl) && <a href={keyPageLink(preset.dashboardUrl)} target="_blank" rel="noreferrer">{translateInterface("Get a key from the provider")}</a>}</span></div>
    {current && <div className="field"><label htmlFor="provider-key-label">{translateInterface("Key label (optional)")}</label><input id="provider-key-label" value={label} onChange={event => setLabel(event.target.value)} /><span className="help">{translateInterface("A name to tell keys apart, such as whose account it is.")}</span></div>}
    {!endpointFirst && endpointPart}
    <div className="form-actions"><button className="btn-primary" disabled={Boolean(busy)} type="submit">{busy === "save" ? translateInterface("Connecting…") : current ? translateInterface("Add API key") : translateInterface("Connect provider")}</button></div>
  </form>;

  return <div className="page provider-detail">
    <PageHeader back={{ href: "/providers", label: translateInterface("Providers") }} title={preset?.label || id}
      leading={preset && <IconAvatar iconKey={fromApp ? undefined : preset.id} src={fromApp?.icon} name={preset.label} size={40} />}
      meta={stateLabel ? <StateWord tone={connectionTone(stateLabel)}>{translateInterface(stateLabel)}</StateWord> : data && preset ? <StateWord icon="plug">{translateInterface("Not connected")}</StateWord> : undefined}
      description={!data || !preset ? undefined : current ? translateInterface("{way}, {count} discovered models", {way: fromApp ? translateInterface("From the {app} app", {app: fromApp.name}) : translateInterface(wayOf(preset)), count: connection?.models.length || allModels.length}) : undefined}
      actions={current && <>
        {current.custom && <button type="button" disabled={Boolean(busy)} onClick={() => setSaving(true)}><Icon name="download" size={16} />{translateInterface("Save as a file")}</button>}
        <button type="button" disabled={Boolean(busy) || !data} onClick={() => void perform("refresh", () => refresh())}><Icon name="refresh" size={16} />{busy === "refresh" ? translateInterface("Refreshing models…") : translateInterface("Refresh models")}</button>
      </>} />
    {saving && current && <SaveAsFile name={current.name} label={preset?.label || current.name} hasKey={current.hasApiKey} hasHeaders={Boolean(current.hasHeaders)} onClose={() => setSaving(false)} />}
    {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}{!data && <button type="button" className="btn-sm" onClick={() => void load().catch(() => setError(translateInterface("The request could not finish. Try again.")))}>{translateInterface("Retry loading provider")}</button>}</div></div>}
    {notice && <div className="notice success" role="status"><Icon name="ok" /><div>{notice}</div></div>}
    {current && preset && connectionTone(stateLabel) === "warning" && <Banner title={attentionTitle(translateInterface, preset.label, stateLabel)}
      actions={stateLabel === "Out of credit" ? keyPageLink(preset.dashboardUrl) && <a className="btn btn-primary" href={keyPageLink(preset.dashboardUrl)} target="_blank" rel="noreferrer"><Icon name="ext" size={16} />{translateInterface("Open the provider's website")}</a>
        : fix && <button type="button" className="btn-primary" onClick={event => jumpTo(event, "accounts", fix === "Add a key" ? "add-another" : undefined)}>{translateInterface(fix)}</button>}>
      <p>{attentionText(translateInterface, stateLabel)}</p>
    </Banner>}
    {arrived && current && preset && connection !== undefined && <div role="status"><Arrived name={preset.label} models={connection?.models.length ? connection.models : allModels.map(() => ({ kinds: ["chat"] }))} onChoose={connection?.models.length ? () => setChoosing(true) : undefined} onDismiss={() => setArrived(false)} /></div>}
    {choosing && preset && connection && <ChooseDefaultsModal name={preset.label} connection={connection} onClose={() => setChoosing(false)} onSaved={(group, count) => {
      setChoosing(false); setArrived(false); setNotice(translateInterface("{count} defaults saved in {group}.", { count, group: group.name }));
    }} />}
    {!data ? !error && <div className="loading-skeleton"><FormSkeleton label={translateInterface("Loading provider accounts")} fields={2} /><FormSkeleton label={translateInterface("Loading provider settings")} /></div>
      : !preset ? <EmptyState icon="plug" title={translateInterface("Provider not found")} actions={<Link className="btn btn-primary" href="/providers">{translateInterface("Open providers")}</Link>}><p>{translateInterface("Provider not found. Choose a provider or add a custom endpoint.")}</p></EmptyState>
      : <>
        {!current && !signIn && keyForm}
        {fromApp && <Section id="app" title={translateInterface("The {app} app", {app: fromApp.name})}
          description={translateInterface("This provider comes with the {app} app in the Market, for everyone the app lets in. Remove the app in the Market to remove it.", {app: fromApp.name})}>
          {fromApp.state === "stopped" && <p><StateWord>{translateInterface("The app is stopped")}</StateWord> <span className="help">{translateInterface("Its models are unavailable until the app runs again.")}</span></p>}
        </Section>}
        {(current || signIn) && !fromApp && <Section id="accounts" title={!current ? translateInterface("Connect {provider}", {provider: preset.label}) : signIn ? translateInterface("Accounts") : translateInterface("Keys")} description={!current ? translateInterface("Sign in with an account you already have. Your apps can then use its models.") : signIn ? translateInterface("Signed-in accounts Pointer may use for this provider. With more than one, Pointer moves to the next when one runs out of quota.") : translateInterface("Keys Pointer may use for this provider. With more than one, Pointer moves to the next when one runs out of quota.")}>
          <ProviderAccounts provider={provider} auth={auth} configured={Boolean(current)} revision={revision} onChanged={() => refresh()} onReauthenticate={account => {
            void perform("login", async () => {
              setFlow(await api.post<Login>("/api/connections/oauth/login", { provider, accountId: account.id, reauth: true, addAccount: true, openBrowser: false }));
            });
          }} />
          {current && !flow
            ? <details id="add-another" className="disclosure add-another"><summary><Icon name="plus" size={16} />{signIn ? translateInterface("Add another account") : translateInterface("Add another key")}</summary>
                <div className="disclosure-body">{signIn && <p className="help">{translateInterface("Sign in with a second account to share the load.")}</p>}{signIn ? signInFlow : keyForm}</div></details>
            : signIn ? signInFlow : keyForm}
        </Section>}
        {current && <ProviderOperations name={provider} disabled={fromApp ? fromApp.paused : current.disabled === true} onChanged={() => refresh()} />}
        {current && !(fromApp?.state === "stopped") && <ProviderModels connection={connection} engineModels={allModels} onChanged={load} onChooseDefaults={() => setChoosing(true)} />}
        {current && !fromApp && <Section id="advanced" title={translateInterface("Advanced")} description={translateInterface("Per-model settings for this provider. Most households never need them.")}>
          <div className="panels">
            <ProviderSettings name={provider} models={allModels} onChanged={() => refresh()} />
            <ProviderModelControls key={provider} name={provider} models={allModels} onChanged={() => refresh()} />
          </div>
        </Section>}
      </>}
  </div>;
}
