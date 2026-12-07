"use client";
import { usePointerTranslations, usePointerFormats } from "@/lib/i18n";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";
import { Modal } from "./Modal";
import { ConfirmDialog, Icon, StateWord, Switch } from "./ui";

type Quota = { fiveHourPercent?: number; weeklyPercent?: number; monthlyPercent?: number;
  shortPercent?: number; shortResetAt?: number; shortWindowSeconds?: number; credits?: { unlimited?: boolean; balance?: number; observedAt: number };
  fiveHourResetAt?: number; weeklyResetAt?: number; monthlyResetAt?: number; updatedAt?: number;
  customWindows?: Array<{ label: string; percent: number; resetAt?: number }>;
  creditsUsd?: { remaining: number; used: number; limit: number } };
type Account = { id: string; label?: string; alias?: string; email?: string; plan?: string; isMain?: boolean;
  hasCredential?: boolean; active?: boolean; paused?: boolean; needsReauth?: boolean; cooldownUntil?: number;
  quota?: Quota | null; quotaMode?: string; quotaUnavailable?: boolean; quotaFailure?: string; priority?: number; healthLabel?: string; healthSummary?: string; healthAction?: string };
type Pool = { kind: string; supported: string[]; enabled: boolean | null; enabledEffective?: boolean;
  strategy?: string | null; stickyLimit?: number | null; autoSwitchThreshold?: number | null; quotaWindow?: string | null; nativeMessages?: boolean | null; maxConcurrentPerAccount?: number | null };


/** Quota as meters: how much of each window is used and when it resets. */
export function QuotaView({ quota, mode, unavailable }: { quota?: Quota | null; mode?: string; unavailable?: boolean }) {
  const translateInterface = usePointerTranslations();
  const format = usePointerFormats();
  const date = (value?: number) => value ? format.date(value < 1e12 ? value * 1000 : value) : translateInterface("Not reported");

  if (!quota) return <p className="help">{unavailable ? translateInterface("Quota lookup failed; no current reading.") : mode === "unsupported" ? translateInterface("This provider does not report quota.") : translateInterface("No quota reading yet.")}</p>;
  const windows = [...(quota.customWindows ?? [])];
  if (typeof quota.shortPercent === "number") windows.push({ label: quota.shortWindowSeconds ? translateInterface("{value0}-minute", { value0: Math.round(quota.shortWindowSeconds / 60) }) : translateInterface("Burst"), percent: quota.shortPercent, resetAt: quota.shortResetAt });
  for (const [name, percent, reset] of [["5-hour", quota.fiveHourPercent, quota.fiveHourResetAt], ["Weekly", quota.weeklyPercent, quota.weeklyResetAt], ["Monthly", quota.monthlyPercent, quota.monthlyResetAt]] as const)
    if (typeof percent === "number") windows.push({ label: translateInterface(name), percent, resetAt: reset });
  return <div className="quota">
    {windows.map((window, i) => <div className="quota-window" key={`${window.label}-${i}`}>
      <div className="quota-line"><strong>{translateInterface("{label}: {percent} used", {label: window.label, percent: format.number(window.percent / 100, {style: "percent", maximumFractionDigits: 1})})}</strong><small>{translateInterface("Resets at {date}", {date: date(window.resetAt)})}</small></div>
      <div className="meter" aria-hidden="true"><span className={window.percent >= 90 ? "danger" : window.percent >= 75 ? "warning" : ""} style={{ width: `${Math.min(100, Math.max(0, window.percent))}%` }} /></div>
    </div>)}
    {quota.credits && <p className="help">{translateInterface("Subscription credits: {value}, observed {date}", {value: quota.credits.unlimited ? translateInterface("Unlimited") : quota.credits.balance == null ? translateInterface("Not reported") : format.number(quota.credits.balance), date: date(quota.credits.observedAt)})}</p>}
    {quota.creditsUsd && <p className="help">{translateInterface("Reported credit balance: {amount}", {amount: format.price(quota.creditsUsd.remaining, 2)})}</p>}
    <p className="help">{translateInterface("Reading from {date}", {date: date(quota.updatedAt)})}</p>
  </div>;
}
export function ProviderAccounts({ provider, auth, configured, revision, onChanged, onReauthenticate }: {
  provider: string; auth: string; configured: boolean; revision: number; onChanged: () => Promise<void>;
  onReauthenticate: (account: { id: string }) => void;
}) {
  const translateInterface = usePointerTranslations();
  const format = usePointerFormats();
  const date = (value?: number) => value ? format.date(value < 1e12 ? value * 1000 : value) : translateInterface("Not reported");

  const codex = auth === "forward"; const oauth = auth === "oauth"; const encoded = encodeURIComponent(provider);
  const [accounts, setAccounts] = useState<Account[]>([]); const [active, setActive] = useState<string | null>(null);
  const [pool, setPool] = useState<Pool | null>(null); const [error, setError] = useState(""); const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Account | null>(null); const [alias, setAlias] = useState("");
  const [removing, setRemoving] = useState<Account | null>(null);
  const [failover, setFailover] = useState<number | null>(null);
  const [quota, setQuota] = useState<Quota | null>(null);
  const load = useCallback(async (refresh = false) => {
    if (!configured && !codex && !oauth) { setAccounts([]); setPool(null); return; }
    const url = codex ? `/api/connections/codex-auth/accounts${refresh ? "?refresh=1" : ""}` : oauth ? `/api/connections/oauth/accounts?provider=${encoded}&quota=1${refresh ? "&refresh=1" : ""}` : `/api/connections/providers/keys?name=${encoded}&quota=1${refresh ? "&refresh=1" : ""}`;
    const result = await api.get<{ accounts?: Account[]; keys?: Account[]; activeAccountId?: string; activeCodexAccountId?: string; activeId?: string }>(url);
    setAccounts((result.accounts ?? result.keys ?? []).filter(row => !row.isMain || row.hasCredential));
    setActive(result.activeAccountId ?? result.activeCodexAccountId ?? result.activeId ?? null);
    if (codex) { const settings = await api.get<{ activeCodexAccountId: string | null; upstreamFailoverThreshold: number }>("/api/connections/codex-auth/active"); setActive(settings.activeCodexAccountId); setFailover(settings.upstreamFailoverThreshold); }
    if (configured && (codex || oauth)) {
      try { setPool(await api.get<Pool>(`/api/connections/pool/settings?provider=${encoded}`)); }
      catch { setPool(null); setError(translateInterface("Account pool unavailable: {value0}", { value0: translateInterface("The operation failed.") })); }
    }
    try {
      const result = await api.get<{ reports: Array<{ provider: string; quota?: Quota | null }> }>(`/api/connections/provider-quotas${refresh ? "?refresh=1" : ""}`);
      setQuota(result.reports.find(row => row.provider === provider)?.quota ?? null);
    } catch { setError(translateInterface("Provider quota unavailable: {value0}", { value0: translateInterface("The operation failed.") })); }
  }, [configured, codex, oauth, encoded, provider]);
  useEffect(() => { void load().catch(() => setError(translateInterface("The operation failed."))); }, [load, revision]);
  async function perform(task: () => Promise<unknown>, inventoryChanged = false) {
    if (busy) return; setBusy(true); setError("");
    try { await task(); if (inventoryChanged) await onChanged(); await load(); }
    catch { setError(translateInterface("The operation failed.")); } finally { setBusy(false); }
  }
  const accountBody = (account: Account) => codex ? { id: account.id } : oauth ? { provider, accountId: account.id } : { name: provider, id: account.id };
  const endpoint = (action: string) => `/api/connections/${codex ? "codex-auth/accounts" : oauth ? "oauth/accounts" : "providers/keys"}/${action}`;
  async function select(account: Account) {
    await api.put(codex ? "/api/connections/codex-auth/active" : endpoint("active"), codex ? { accountId: account.id } : accountBody(account));
  }
  async function remove(account: Account) {
    const path = codex ? `codex-auth/accounts?id=${encodeURIComponent(account.id)}` : oauth ? `oauth/accounts?provider=${encoded}&id=${encodeURIComponent(account.id)}` : `providers/keys?name=${encoded}&id=${encodeURIComponent(account.id)}`;
    await api.del(`/api/connections/${path}`);
  }
  const savePool = (patch: object) => perform(() => api.put("/api/connections/pool/settings", { provider, ...patch }));
  const nameOf = (account: Account) => account.alias || account.label || account.email || translateInterface("Connected account");
  const hasPoolSettings = Boolean(pool?.supported?.length) || (codex && failover !== null);

  return <div className="provider-accounts">
    {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
    {accounts.length === 0 ? configured && <p className="help">{translateInterface("No connected account or key.")}</p> :
    <ul className="list">{accounts.map(account => {
      const isActive = active === account.id || account.active;
      return <li key={account.id}><div className="account">
        <div className="account-head">
          <span className="avatar" aria-hidden="true">{nameOf(account).slice(0, 1).toUpperCase()}</span>
          <span className="row-main"><strong>{nameOf(account)}</strong>{(account.plan || account.email && account.email !== nameOf(account)) && <span className="row-sub">{[account.email !== nameOf(account) ? account.email : "", account.plan].filter(Boolean).join(", ")}</span>}</span>
          {account.needsReauth ? <StateWord tone="warning">{translateInterface("Sign-in required")}</StateWord> : account.paused ? <StateWord>{translateInterface("Paused")}</StateWord> : isActive ? <StateWord tone="success">{translateInterface("Active")}</StateWord> : <StateWord tone="info" icon="ok">{translateInterface("Available")}</StateWord>}
        </div>
        {account.healthLabel && <p className="help">{account.healthLabel}: {account.healthSummary} {account.healthAction}</p>}
        {account.cooldownUntil && <p className="help">{translateInterface("Resting after errors until {date}", {date: date(account.cooldownUntil)})}</p>}
        <QuotaView quota={account.quota} mode={account.quotaMode} unavailable={account.quotaUnavailable} />
        {account.quotaFailure && <p className="help">{account.quotaFailure.replaceAll("_", " ")}</p>}
        {codex && <div className="field narrow"><label htmlFor={`priority-${account.id}`}>{translateInterface("Pool priority (higher first)")}</label><input id={`priority-${account.id}`} key={`priority-${account.id}-${account.priority}`} type="number" defaultValue={account.priority ?? 0} min={-100} max={100} disabled={busy} onBlur={event => { if (Number(event.target.value) !== (account.priority ?? 0)) void perform(() => api.put(endpoint("priority"), { id: account.id, priority: Number(event.target.value) })); }} /></div>}
        <div className="account-actions">
          {(codex || oauth) && account.needsReauth && <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={() => onReauthenticate(account)}>{translateInterface("Sign in again")}</button>}
          {!isActive && <button type="button" className="btn-sm" disabled={busy || account.paused || account.needsReauth} onClick={() => void perform(() => select(account))}>{codex || oauth ? translateInterface("Use account") : translateInterface("Use key")}</button>}
          {!account.isMain && <button type="button" className="btn-quiet btn-sm" disabled={busy} onClick={() => { setEditing(account); setAlias(account.alias || account.label || ""); }}>{translateInterface("Rename")}</button>}
          {(codex || oauth && account.paused !== undefined) && <button type="button" className="btn-quiet btn-sm" disabled={busy} onClick={() => void perform(() => api.put(endpoint("pause"), { ...accountBody(account), paused: !account.paused }))}>{account.paused ? translateInterface("Resume account") : translateInterface("Pause account")}</button>}
          {(codex || oauth) && !account.needsReauth && <button type="button" className="btn-quiet btn-sm" disabled={busy} onClick={() => onReauthenticate(account)}>{translateInterface("Sign in again")}</button>}
          {(codex || provider === "anthropic") && <button type="button" className="btn-quiet btn-sm" disabled={busy} onClick={() => void perform(() => api.post(endpoint("clear-cooldown"), accountBody(account)))}>{translateInterface("Clear cooldown")}</button>}
          {!account.isMain && <button type="button" className="btn-quiet btn-sm danger" disabled={busy} onClick={() => setRemoving(account)}>{codex || oauth ? translateInterface("Remove account") : translateInterface("Remove key")}</button>}
        </div>
      </div></li>;
    })}</ul>}
    {(configured || accounts.length > 0) && <div className="account-tools">
      <button type="button" className="btn-quiet btn-sm" disabled={busy || !configured && !codex && !oauth} onClick={() => void perform(() => load(true))}><Icon name="refresh" size={16} />{busy ? translateInterface("Working…") : translateInterface("Refresh quota")}</button>
      {quota && <details className="disclosure"><summary>{translateInterface("Provider quota and balance")}<Icon name="chevron" size={16} /></summary><div className="disclosure-body"><QuotaView quota={quota} /></div></details>}
    </div>}
    {editing && <Modal title={codex || oauth ? translateInterface("Rename account") : translateInterface("Rename key")} onClose={() => setEditing(null)}><form className="form-stack" onSubmit={event => { event.preventDefault(); void perform(async () => { await api.put(endpoint("alias"), { ...accountBody(editing), alias }); setEditing(null); }); }}>
      <div className="field"><label htmlFor="account-alias">{translateInterface("Account label")}</label><input id="account-alias" value={alias} onChange={event => setAlias(event.target.value)} maxLength={80} /><span className="help">{translateInterface("A name to tell accounts apart, such as whose account it is.")}</span></div>
      <div className="dialog-actions"><button type="button" onClick={() => setEditing(null)}>{translateInterface("Cancel")}</button><button disabled={busy} className="btn-primary">{translateInterface("Save label")}</button></div></form></Modal>}
    {removing && <ConfirmDialog title={translateInterface("Remove {name}?", {name: nameOf(removing)})} confirmLabel={codex || oauth ? translateInterface("Remove account") : translateInterface("Remove key")} busy={busy}
      onCancel={() => setRemoving(null)} onConfirm={() => void perform(() => remove(removing), true).then(() => setRemoving(null))}>
      <p>{translateInterface("Pointer stops using this account or key. Requests go to the provider's other accounts, if it has any. You can add it again later.")}</p>
    </ConfirmDialog>}
    {hasPoolSettings && <details className="panel"><summary><Icon name="settings" /><span><strong>{translateInterface("Account pool")}</strong><small>{translateInterface("How Pointer shares requests between accounts.")}</small></span><Icon name="chevron" /></summary>
      <div className="panel-body"><div className="form-grid">
      {pool?.supported?.includes("enabled") && <div className="field wide"><Switch disabled={busy} checked={pool.enabledEffective ?? pool.enabled ?? false} onChange={checked => void savePool({ enabled: checked })} label={translateInterface("Use account pool")} /></div>}
      {pool?.supported?.includes("strategy") && <div className="field"><label htmlFor="pool-strategy">{translateInterface("Selection strategy")}</label><select id="pool-strategy" disabled={busy} value={pool.strategy ?? "quota"} onChange={event => void savePool({ strategy: event.target.value })}>{["quota", "round-robin", "fill-first", ...(codex ? ["reset-first"] : []), ...(provider === "kiro" ? ["least-loaded"] : [])].map(value => <option key={value} value={value}>{translateInterface(value)}</option>)}</select></div>}
      {pool?.supported?.includes("stickyLimit") && <div className="field"><label htmlFor="pool-sticky">{translateInterface("Requests before rotating")}</label><input id="pool-sticky" key={`sticky-${pool.stickyLimit}`} type="number" min={1} max={100} defaultValue={pool.stickyLimit ?? 1} disabled={busy} onBlur={event => { if (Number(event.target.value) !== pool.stickyLimit) void savePool({ stickyLimit: Number(event.target.value) }); }} /></div>}
      {pool?.supported?.includes("quotaWindow") && <div className="field"><label htmlFor="pool-window">{translateInterface("Quota window")}</label><select id="pool-window" disabled={busy} value={pool.quotaWindow ?? "five-hour"} onChange={event => void savePool({ quotaWindow: event.target.value })}>{["five-hour", "weekly", "max-utilization"].map(value => <option key={value} value={value}>{translateInterface(value)}</option>)}</select></div>}
      {pool?.supported?.includes("maxConcurrentPerAccount") && <div className="field"><label htmlFor="pool-cap">{translateInterface("Concurrent requests per account")}</label><input id="pool-cap" key={`cap-${pool.maxConcurrentPerAccount}`} type="number" min={1} max={100} defaultValue={pool.maxConcurrentPerAccount ?? ""} placeholder={translateInterface("Engine default")} disabled={busy} onBlur={event => { const value = event.target.value ? Number(event.target.value) : null; if (value !== pool.maxConcurrentPerAccount) void savePool({ maxConcurrentPerAccount: value }); }} /></div>}
      {pool?.supported?.includes("autoSwitchThreshold") && <div className="field"><label htmlFor="pool-threshold">{translateInterface("Switch at usage percent")}</label><input id="pool-threshold" key={`threshold-${pool.autoSwitchThreshold}`} type="number" min={0} max={100} defaultValue={pool.autoSwitchThreshold ?? 80} disabled={busy} onBlur={event => { if (Number(event.target.value) !== pool.autoSwitchThreshold) void savePool({ autoSwitchThreshold: Number(event.target.value) }); }} /></div>}
      {codex && failover !== null && <div className="field"><label htmlFor="pool-failover">{translateInterface("Consecutive failures before changing accounts (0 disables)")}</label><input id="pool-failover" key={`failover-${failover}`} type="number" min={0} max={20} defaultValue={failover} disabled={busy} onBlur={event => { if (Number(event.target.value) !== failover) void perform(() => api.put("/api/connections/codex-auth/failover", { threshold: Number(event.target.value) })); }} /></div>}
      {pool?.supported?.includes("nativeMessages") && <div className="field wide"><Switch disabled={busy} checked={pool.nativeMessages ?? true} onChange={checked => void savePool({ nativeMessages: checked })} label={translateInterface("Prefer native Messages requests")} /></div>}
      </div><p className="help">{translateInterface("These settings use this provider's upstream account pool.")} {translateInterface("Changes save as you make them.")}</p></div>
    </details>}
  </div>;
}
