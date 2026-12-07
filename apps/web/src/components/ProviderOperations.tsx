"use client";
import { usePointerTranslations, usePointerFormats } from "@/lib/i18n";

import { useEffect, useState } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { Icon, Section, Stat, StateWord } from "./ui";
type Stats = { provider: string; requests: number; attemptCount: number; inputTokens?: number;
  outputTokens?: number; throughputTokensPerSec?: number; throughputSamples?: number;
  cacheHitRate?: number | null; estimatedCostUsd?: number; priceCoverageRatio?: number;
  pricedRequests?: number; unpricedRequests?: number };

/** The provider's last week in numbers, with the check and pause controls. */
export function ProviderOperations({ name, disabled, onChanged }: { name: string; disabled: boolean; onChanged: () => Promise<void> }) {
  const translateInterface = usePointerTranslations();
  const format = usePointerFormats();

  const [stats, setStats] = useState<Stats | null | undefined>(undefined); const [error, setError] = useState("");
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null); const [busy, setBusy] = useState(false);
  const path = `/api/connections/providers?name=${encodeURIComponent(name)}`;
  useEffect(() => { void api.get<{ providers: Stats[] }>("/api/connections/usage?range=7d").then(data => setStats(data.providers.find(row => row.provider === name) ?? null)).catch(() => setError(translateInterface("The operation failed."))); }, [name]);
  async function perform(task: () => Promise<void>) { setBusy(true); setError(""); setNotice(null); try { await task(); } catch { setError(translateInterface("Operation failed.")); } finally { setBusy(false); } }
  const unknown = translateInterface("Unknown");
  return <Section id="status" title={translateInterface("Last 7 days")} description={disabled ? translateInterface("Paused: apps do not use this provider until you resume it.") : translateInterface("What this provider did for your apps and tests.")}
    actions={<>
      <button type="button" className="btn-sm" disabled={busy} onClick={() => void perform(async () => {
        const result = await api.post<{ ok?: boolean; applicable?: boolean; latencyMs?: number; message?: string; error?: string; reason?: string }>(`/api/connections/providers/test?name=${encodeURIComponent(name)}`, {});
        setNotice({ ok: Boolean(result.ok), text: result.applicable === false ? translateInterface("No connectivity probe: {reason}.", {reason: result.reason || translateInterface("not supported")}) : result.ok ? result.message ? translateInterface("Connection result: {details}", {details: result.message}) : translateInterface("Catalog connection succeeded in {latency} ms. Inference must be tested separately.", {latency: result.latencyMs == null ? unknown : format.number(result.latencyMs)}) : translateInterface("Connection probe failed: {error}", {error: result.error || translateInterface("no successful response")}) });
      })}><Icon name="plug" size={16} />{translateInterface("Check connection")}</button>
      <button type="button" className="btn-sm" disabled={busy} onClick={() => void perform(async () => { await api.patch(path, { disabled: !disabled }); await onChanged(); })}><Icon name={disabled ? "refresh" : "pause"} size={16} />{disabled ? translateInterface("Resume provider") : translateInterface("Pause provider")}</button>
    </>}>
    {disabled && <p><StateWord>{translateInterface("Provider paused")}</StateWord></p>}
    {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
    {notice && <div className={`notice ${notice.ok ? "success" : "warning"}`} role="status"><Icon name={notice.ok ? "ok" : "warn"} /><div>{notice.text}</div></div>}
    {stats ? <>
      <div className="stats compact" role="group" aria-label={translateInterface("Last 7 days")}>
        <Stat label={translateInterface("Requests")} value={format.number(stats.requests)} note={translateInterface("{count} attempts", {count: stats.attemptCount})} />
        <Stat label={translateInterface("Tokens")} value={stats.inputTokens == null ? unknown : format.tokens((stats.inputTokens ?? 0) + (stats.outputTokens ?? 0))} note={translateInterface("{input} in, {output} out", {input: format.tokens(stats.inputTokens ?? null), output: format.tokens(stats.outputTokens ?? null)})} />
        <Stat label={translateInterface("Throughput")} value={stats.throughputTokensPerSec === undefined ? unknown : format.metric(stats.throughputTokensPerSec, " t/s")} note={translateInterface("{count} samples", {count: stats.throughputSamples ?? 0})} />
        <Stat label={translateInterface("Cache hits")} value={stats.cacheHitRate == null ? unknown : format.number(stats.cacheHitRate, {style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1})} />
        <Stat label={translateInterface("API price estimate")} value={stats.estimatedCostUsd === undefined || !stats.pricedRequests ? unknown : format.cost(stats.estimatedCostUsd)} note={translateInterface("{priced} priced, {unpriced} unpriced", {priced: format.number(stats.pricedRequests ?? 0), unpriced: stats.unpricedRequests == null ? unknown : format.number(stats.unpricedRequests)})} />
      </div>
      <p className="help">{translateInterface("Subscription billing is not inferred.")} <Link href="/dashboard">{translateInterface("View usage overview")}</Link></p>
    </> : stats === undefined ? <p role="status" className="help">{error ? translateInterface("Measurements unavailable.") : translateInterface("Loading measurements…")}</p> : <p className="help">{translateInterface("No retained usage measurements for this provider.")}</p>}
  </Section>;
}
