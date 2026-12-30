"use client";
import { usePointerTranslations, usePointerFormats } from "@/lib/i18n";

import Link from "next/link";
import { IconAvatar } from "@/components/IconAvatar";
import { inventory, type Inventory } from "@/lib/provider-inventory";
import { CardsSkeleton, TableSkeleton } from "@/components/LoadingSkeleton";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { RecentActivity } from "@/components/RecentActivity";
import { usageAmount, type StatsResponse } from "@/lib/stats";
import { JOB_ORDER, type ModelKind } from "@/lib/model-kind";
import { useModelKindLabel } from "@/components/ModelKindBadge";
import { connectionFix, connectionTone } from "@/lib/provider-state";
import { Banner, Confidence, EmptyState, Icon, PageHeader, Section, Stat, Stats, StateWord } from "@/components/ui";
import { useProviderLabel } from "@/lib/provider-names";
import { OUTCOMES, outcomeWords, sourceWord, usageProvider } from "@/lib/usage-words";
import { axisTicks, countAxis, fillDays } from "@/lib/chart";

const ENTITY_LABELS: Record<string, string> = {model: "Model", provider: "Provider", instance: "App", key: "Key", source: "Source", outcome: "Outcome"};
const GROUP_TITLES: Record<string, string> = {model: "Usage by model", provider: "Usage by provider", instance: "Usage by app", key: "Usage by key", source: "Usage by source", outcome: "Usage by outcome"};
const PERIODS = [1, 7, 30, 90];

type Breakdown = { group: string; items: Array<{ id: string | null; label: string | null; requests: number; inputTokens: number; outputTokens: number; totalCost: number | null; avgLatency: number | null; avgTtfb: number | null; successRate: number | null }> };

export default function OverviewPage() {
  const translateInterface = usePointerTranslations();
  const format = usePointerFormats();
  const { metric } = format;
  const [connections, setConnections] = useState<Inventory | null>(null);
  const [connectionError, setConnectionError] = useState("");
  const [loading, setLoading] = useState(true);
  const loadConnections = () => { setConnectionError(""); return inventory().then(setConnections).catch(() => setConnectionError(translateInterface("Provider connections could not load."))); };
  useEffect(() => { void loadConnections(); }, []);
  const [days, setDays] = useState(30);
  const [source, setSource] = useState("");
  const [outcome, setOutcome] = useState("");
  const [kind, setKind] = useState<ModelKind | "">("");
  const kindLabel = useModelKindLabel();
  const [entity, setEntity] = useState("model");
  const [entityId, setEntityId] = useState("");
  const [group, setGroup] = useState("model");
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [breakdown, setBreakdown] = useState<Breakdown | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    // The last numbers stay on screen while new ones load: the filter bar below them must not unmount
    // while someone is typing into it.
    setLoading(true);
    const params = new URLSearchParams({ days: String(days) });
    if (source) params.set("source", source);
    if (outcome) params.set("outcome", outcome);
    if (kind) params.set("kind", kind);
    if (entityId.trim()) params.set(entity, entityId.trim());
    const breakdownParams = new URLSearchParams(params); breakdownParams.set("group", group);
    setError("");
    Promise.all([api.get<StatsResponse>(`/api/stats/summary?${params}`), api.get<Breakdown>(`/api/stats/breakdown?${breakdownParams}`)])
      .then(([nextStats, nextBreakdown]) => { if (!current) return; setStats(nextStats); setBreakdown(nextBreakdown); })
      .catch(() => { if (current) { setError(translateInterface("Failed to load overview")); setStats(null); setBreakdown(null); } })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [days, source, outcome, kind, entity, entityId, group]);

  const configured = connections?.providers.filter(provider => provider.connection?.setup) ?? [];
  const attention = configured.filter(provider => connectionTone(provider.connection?.label) === "warning");
  const presetOf = (name: string) => connections?.presets.find(item => (item.oauthProvider || item.id) === name);
  const knownProviderLabel = useProviderLabel();
  const providerLabel = (name: string) => presetOf(name)?.label || knownProviderLabel(name);
  const providerHref = (name: string) => `/providers/${encodeURIComponent(presetOf(name)?.id || name)}`;
  const activeFilters = [source, outcome, kind, entityId.trim()].filter(Boolean).length;
  const clearFilters = () => { setSource(""); setOutcome(""); setKind(""); setEntityId(""); };
  /** A breakdown row sets the filter to itself: its exact id (a provider's is an opaque row id no screen
   *  shows), or the source or outcome it stands for. */
  const filterTo = (by: string, id: string) => {
    if (by === "source") setSource(id);
    else if (by === "outcome") setOutcome(id);
    else { setEntity(by); setEntityId(id); }
  };
  const period = days === 1 ? translateInterface("Last 24 hours") : translateInterface("Last {count} days", {count: days});
  const notSetUp = Boolean(connections && !connectionError && configured.length === 0);
  const today = new Date().toISOString().slice(0, 10);
  const dayLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString(translateInterface.locale, {timeZone: "UTC", day: "numeric", month: "short"});

  /** A breakdown row's name in words: a provider's, instance's, key's or model's name, how a request ended,
   *  where it came from. Only a model without a catalogue name keeps its model id. */
  const usageName = (by: string, row: Breakdown["items"][number]) => {
    if (!row.id) return translateInterface("Unassigned");
    if (by === "outcome") return translateInterface(outcomeWords(row.id).text);
    if (by === "source") return translateInterface(sourceWord(row.id));
    if (by === "provider") {
      const who = usageProvider(row.id, row.label);
      return "name" in who ? providerLabel(who.name) : translateInterface(who.text);
    }
    if (by === "instance") return row.label ?? translateInterface("Removed app");
    if (by === "key") return row.label ?? translateInterface("Removed key");
    return row.label ?? <span className="mono">{row.id}</span>;
  };
  const periodSwitch = <div className="seg" role="group" aria-label={translateInterface("Usage range")}>{PERIODS.map((value) => <button key={value} type="button" aria-pressed={days === value} onClick={() => setDays(value)}>{value === 1 ? translateInterface("24 hours") : translateInterface("{count} days", {count: value})}</button>)}</div>;

  const firstFix = attention[0];
  const fixLabel = firstFix ? connectionFix(firstFix.connection?.label) : undefined;
  const status = connectionError
    ? <Banner tone="danger" title={translateInterface("Provider connections could not load.")} actions={<button type="button" onClick={() => void loadConnections()}><Icon name="refresh" size={16} />{translateInterface("Retry")}</button>}>
        <p>{translateInterface("Usage below still shows what Pointer recorded.")}</p></Banner>
    : !connections ? null
    : firstFix
      ? <Banner title={attention.length === 1 ? translateInterface("{provider} needs attention", {provider: providerLabel(firstFix.name)}) : translateInterface("Some providers need attention")} headingId="ai-status"
          actions={<><Link className="btn btn-primary" href={providerHref(firstFix.name)}>{fixLabel ? translateInterface("{action}: {provider}", {action: translateInterface(fixLabel), provider: providerLabel(firstFix.name)}) : translateInterface("Open {provider}", {provider: providerLabel(firstFix.name)})}</Link><Link className="btn" href="/providers">{translateInterface("Open providers")}</Link></>}>
          <p>{translateInterface("{providers}: sign in again or add a key. Their models are unavailable until then.", {providers: attention.map(provider => providerLabel(provider.name)).join(", ")})}</p>
        </Banner>
      : configured.length
        ? <Banner tone="success" title={translateInterface("Providers connected")} headingId="ai-status" actions={<Link className="btn" href="/test-model"><Icon name="flask" size={16} />{translateInterface("Test a model")}</Link>}>
            <p>{translateInterface("{providers} connected, {models} models discovered. Test a model to check that it answers.", {providers: configured.length, models: connections.models.length})}</p>
          </Banner>
        : null;

  return <div className="page overview">
    <PageHeader title={translateInterface("Overview")} description={translateInterface("Whether your AI providers are connected, and how your apps use them.")} actions={!notSetUp ? periodSwitch : undefined} />

    {status}

    {notSetUp && <section className="setup-hero" aria-labelledby="ai-status">
      <div className="setup-hero-text">
        <h2 id="ai-status">{translateInterface("AI is not set up yet")}</h2>
        <p>{translateInterface("Pointer connects your apps to AI providers. Connect one provider, and apps that use AI can start working.")}</p>
      </div>
      <div className="setup-hero-actions"><Link className="btn btn-primary" href="/providers"><Icon name="plug" size={16} />{translateInterface("Connect a provider")}</Link></div>
      <div className="setup-hero-part">
        <h3>{translateInterface("What AI does in your apps")}</h3>
        <ul className="examples">
          <li><Icon name="pen" /><span><strong>{translateInterface("Write and summarise")}</strong>{translateInterface("Draft replies, shorten long notes, answer questions.")}</span></li>
          <li><Icon name="search" /><span><strong>{translateInterface("Search the web")}</strong>{translateInterface("Answers that need fresh facts can look them up.")}</span></li>
          <li><Icon name="eye" /><span><strong>{translateInterface("Understand images")}</strong>{translateInterface("Describe a photo or read the text in a picture.")}</span></li>
        </ul>
      </div>
      <div className="setup-hero-part">
        <h3>{translateInterface("How it works")}</h3>
        <ol className="steps">
          <li><strong>{translateInterface("Connect a provider")}</strong><span>{translateInterface("Sign in to an AI service, add its key, or point to a model on your network.")}</span></li>
          <li><strong>{translateInterface("Choose models for a group")}</strong><span>{translateInterface("A group lists the models an app may use, best first.")}</span></li>
          <li><strong>{translateInterface("Apps use their group")}</strong><span>{translateInterface("Each app has its own key and its own group of models.")}</span></li>
        </ol>
      </div>
    </section>}

    {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}

    {loading && !stats && <><CardsSkeleton label={translateInterface("Loading usage summary")} count={5} className="skeleton-grid" /><CardsSkeleton label={translateInterface("Loading request trend")} count={1} className="stack" /><TableSkeleton label={translateInterface("Loading grouped usage")} columns={[translateInterface("Name"), translateInterface("Requests"), translateInterface("Success"), translateInterface("Tokens in / out"), translateInterface("Cost"), translateInterface("Latency / TTFB")]} /></>}

    {stats && !(notSetUp && stats.totals.requests === 0 && !activeFilters) && <>
      <Section id="usage" title={period} description={translateInterface("Requests your apps and tests sent through Pointer.")}>
        {stats.totals.requests === 0
          ? activeFilters
            ? <EmptyState icon="search" title={translateInterface("No matching requests")} actions={<button type="button" onClick={clearFilters}>{translateInterface("Clear filters")}</button>}><p>{translateInterface("Nothing in this period matches the filters below.")}</p></EmptyState>
            : <EmptyState icon="chart" title={translateInterface("No requests in this period")} actions={<><Link className="btn btn-primary" href="/test-model">{translateInterface("Test a model")}</Link><Link className="btn" href="/instances">{translateInterface("Apps and keys")}</Link></>}><p>{translateInterface("Apps send their requests here. Test a model to send the first one.")}</p></EmptyState>
          : <Stats label={translateInterface("Usage summary")}>
              <Stat label={translateInterface("Requests")} value={format.number(stats.totals.requests)} note={<Confidence level={stats.sample.confidence} />} />
              <Stat label={translateInterface("Success rate")} value={metric(stats.totals.successRate, "%")} note={translateInterface("{count} errors", {count: stats.totals.errors})} />
              <Stat label={translateInterface("Total tokens")} value={format.tokens(stats.totals.inputTokens + stats.totals.outputTokens)} note={translateInterface("{input} in, {output} out", {input: format.tokens(stats.totals.inputTokens), output: format.tokens(stats.totals.outputTokens)})} />
              <Stat label={translateInterface("Known cost")} value={format.cost(stats.totals.totalCost)} note={translateInterface("from {count} priced requests", {count: stats.totals.knownCostSamples})} />
              <Stat label={translateInterface("Latency p50 / p95")} value={<>{metric(stats.latency.p50)}<small> / {metric(stats.latency.p95, " ms")}</small></>} note={translateInterface("Throughput {value}", {value: metric(stats.throughput.avg, " t/s")})} />
            </Stats>}
      </Section>

      {stats.totals.requests > 0 && stats.daily.length > 0 && (() => {
        const daily = fillDays(stats.daily, days, new Date(), date => ({ date, requests: 0, successful: 0, cost: 0, inputTokens: 0, outputTokens: 0, successRate: null }));
        const { top, marks } = countAxis(Math.max(...daily.map(day => day.requests)));
        const first = daily[0]; const last = daily[daily.length - 1];
        // At most seven dates under a wide chart and four under a phone's; each sits under its own bar.
        const wide = new Set(axisTicks(daily.length, 7)); const narrow = new Set(axisTicks(daily.length, 4));
        const ticks = [...new Set([...wide, ...narrow])].sort((a, b) => a - b);
        const countsToday = daily.some(day => day.date === today && day.requests > 0);
        return <section className="chart-card" aria-labelledby="trend-title">
          <div className="section">
            <div className="section-head"><div><h2 id="trend-title">{translateInterface("Requests per day")}</h2><p className="section-lede">{countsToday ? translateInterface("Point at a day for its cost. Today is still counting (striped).") : translateInterface("Point at a day for its cost.")}</p></div></div>
            <div className="chart">
              <div className="chart-y" aria-hidden="true">{marks.map(mark => <span key={mark}>{format.number(mark)}</span>)}</div>
              <div className={`chart-plot${daily.length > 45 ? " dense" : ""}`} style={{ backgroundSize: `100% ${100 / (marks.length - 1)}%` }} role="img" aria-label={translateInterface("Requests per day, {from} to {to}", {from: dayLabel(first.date), to: dayLabel(last.date)})}>
                {daily.map(day => <span key={day.date} className={`chart-bar${day.date === today ? " today" : ""}${day.requests === 0 ? " zero" : ""}`}
                  style={{ height: day.requests ? `${Math.max(1, day.requests / top * 100)}%` : undefined }}
                  title={translateInterface("{date}: {requests} requests, {cost}", {date: dayLabel(day.date), requests: day.requests, cost: day.cost == null ? translateInterface("unknown cost") : format.cost(day.cost)})} />)}
              </div>
              <div className="chart-x" aria-hidden="true">{ticks.map(index => <span key={index}
                className={`${index === 0 ? "start" : index === daily.length - 1 ? "end" : ""}${wide.has(index) ? "" : " narrow-only"}${narrow.has(index) ? "" : " wide-only"}`}
                style={index === 0 || index === daily.length - 1 ? undefined : { left: `${(index + 0.5) / daily.length * 100}%` }}>
                {daily[index].date === today ? translateInterface("Today") : dayLabel(daily[index].date)}</span>)}</div>
            </div>
            <details className="disclosure"><summary>{translateInterface("Show as table")}<Icon name="chevron" size={16} /></summary>
              <div className="disclosure-body table-wrap"><table className="data"><thead><tr><th>{translateInterface("Day")}</th><th className="r">{translateInterface("Requests")}</th><th className="r">{translateInterface("Success")}</th><th className="r">{translateInterface("Cost")}</th></tr></thead>
                <tbody>{[...stats.daily].reverse().map(day => <tr key={day.date}><td>{dayLabel(day.date)}</td><td className="r">{format.number(day.requests)}</td><td className="r">{metric(day.successRate, "%")}</td><td className="r">{format.cost(day.cost)}</td></tr>)}</tbody></table></div>
            </details>
          </div>
          <aside className="chart-aside" aria-labelledby="outcomes-title">
            <h3 id="outcomes-title">{translateInterface("Outcomes")}</h3>
            <div className="meter" aria-hidden="true"><span className="success" style={{ width: `${stats.totals.successful / Math.max(1, stats.totals.requests) * 100}%` }} /><span className="danger" style={{ width: `${stats.totals.errors / Math.max(1, stats.totals.requests) * 100}%` }} /></div>
            <dl className="outcomes">
              <div><dt><StateWord tone="success">{translateInterface("Successful")}</StateWord></dt><dd>{format.number(stats.totals.successful)}</dd></div>
              <div><dt><StateWord tone={stats.totals.errors ? "danger" : undefined} icon="fail">{translateInterface("Errors")}</StateWord></dt><dd>{format.number(stats.totals.errors)}</dd></div>
            </dl>
            <dl className="outcomes quiet">
              <div><dt>{translateInterface("First token p50")}</dt><dd>{metric(stats.ttfb.p50, " ms")}</dd></div>
              <div><dt>{translateInterface("Latency p99")}</dt><dd>{metric(stats.latency.p99, " ms")}</dd></div>
            </dl>
            {stats.totals.errors > 0 && !outcome && <button type="button" className="btn-quiet btn-sm" onClick={() => setOutcome("upstream_error")}>{translateInterface("Show provider errors")}</button>}
          </aside>
        </section>;
      })()}

      {stats.jobs?.some(job => job.kind !== "chat") && <Section id="types" title={translateInterface("Usage by type")} description={translateInterface("Every type counts in its own unit.")}>
        <div className="table-wrap"><table className="data stack"><thead><tr><th>{translateInterface("Type")}</th><th className="r">{translateInterface("Requests")}</th><th className="r">{translateInterface("Success")}</th><th className="r">{translateInterface("Amount")}</th><th className="r">{translateInterface("Cost")}</th></tr></thead>
          <tbody>{[...stats.jobs].sort((a, b) => JOB_ORDER.indexOf(a.kind) - JOB_ORDER.indexOf(b.kind)).map(job => {
            const unpriced = job.totalCost == null ? 0 : job.requests - job.knownCostSamples;
            const unmeasured = job.unit === "tokens" || job.quantity == null ? 0 : job.unmeasured;
            return <tr key={job.kind}>
              <td className="lead"><button type="button" className="btn-quiet btn-sm row-filter" title={translateInterface("Show only these requests")} onClick={() => setKind(job.kind)}>{kindLabel(job.kind)}</button></td>
              <td className="r" data-label={translateInterface("Requests")}>{format.number(job.requests)}</td>
              <td className="r" data-label={translateInterface("Success")}>{metric(job.requests ? job.successful / job.requests * 100 : null, "%")}</td>
              <td className="r" data-label={translateInterface("Amount")}><span className="cell-main">{job.unit === "tokens" ? job.kind === "embedding" ? translateInterface("{count} tokens", { count: job.inputTokens }) : translateInterface("{input} in, {output} out", { input: format.tokens(job.inputTokens), output: format.tokens(job.outputTokens) }) : usageAmount(job.unit, job.quantity ?? (job.successful ? null : 0), format, translateInterface)}{unmeasured > 0 && <small>{translateInterface("Unknown for {count}", { count: unmeasured })}</small>}</span></td>
              <td className="r" data-label={translateInterface("Cost")}><span className="cell-main">{format.cost(job.totalCost)}{unpriced > 0 && <small>{translateInterface("Unknown for {count}", { count: unpriced })}</small>}</span></td>
            </tr>;
          })}</tbody></table></div>
      </Section>}
    </>}

    {connections && configured.length > 0 && <Section id="providers" title={translateInterface("Providers")} actions={<Link className="btn btn-quiet" href="/providers">{translateInterface("Manage providers")}</Link>}>
      <ul className="list">{configured.map(provider => {
        const preset = presetOf(provider.name);
        const name = provider.app?.name || preset?.label || provider.name;
        const label = provider.connection?.label ?? "Connection status unavailable";
        const fix = connectionFix(label);
        const count = connections.models.filter(model => model.provider === provider.name).length;
        return <li key={provider.name}><div className="list-row wide">
          <span className="row-lead"><IconAvatar iconKey={provider.app ? undefined : preset?.id || provider.name} src={provider.app?.icon} name={name} size={28} /></span>
          <div className="row-main"><Link href={providerHref(provider.name)}><strong>{name}</strong></Link><span className="row-sub">{translateInterface("{count} discovered models", {count})}</span></div>
          <div className="row-meta"><StateWord tone={connectionTone(label)}>{translateInterface(label)}</StateWord></div>
          <div className="row-end">{fix ? <Link className="btn btn-sm" href={providerHref(provider.name)}>{translateInterface(fix)}</Link> : <Link className="btn btn-quiet btn-sm" href={providerHref(provider.name)}>{translateInterface("Manage")}</Link>}</div>
        </div></li>;
      })}</ul>
    </Section>}
    {!connections && !connectionError && <CardsSkeleton label={translateInterface("Loading provider connections")} count={1} className="stack" />}

    {stats && (stats.totals.requests > 0 || activeFilters > 0) && <>
      <Section id="breakdown" title={translateInterface(GROUP_TITLES[breakdown?.group ?? group] ?? "Usage")}>
        <div className="toolbar" role="group" aria-label={translateInterface("Filter and group")}>
          <label className="filter"><span>{translateInterface("Group by")}</span><select id="usage-group" value={group} onChange={(event) => setGroup(event.target.value)}>{["model","provider","instance","key","source","outcome"].map((value) => <option key={value} value={value}>{translateInterface(ENTITY_LABELS[value] ?? value)}</option>)}</select></label>
          <label className="filter"><span>{translateInterface("Type")}</span><select value={kind} onChange={(event) => setKind(event.target.value as ModelKind | "")}><option value="">{translateInterface("All")}</option>{JOB_ORDER.map(value => <option key={value} value={value}>{kindLabel(value)}</option>)}</select></label>
          <label className="filter"><span>{translateInterface("Source")}</span><select value={source} onChange={(event) => setSource(event.target.value)}><option value="">{translateInterface("All")}</option><option value="proxy">{translateInterface("Apps")}</option><option value="test">{translateInterface("Tests")}</option></select></label>
          <label className="filter"><span>{translateInterface("Outcome")}</span><select value={outcome} onChange={(event) => setOutcome(event.target.value)}><option value="">{translateInterface("All")}</option>{Object.entries(OUTCOMES).map(([code, words]) => <option key={code} value={code}>{translateInterface(words.text)}</option>)}</select></label>
          <div className="filter"><label className="sr-only" htmlFor="usage-entity">{translateInterface("Entity")}</label><select id="usage-entity" value={entity} onChange={(event) => setEntity(event.target.value)}>{["model","provider","instance","key"].map((value) => <option key={value} value={value}>{translateInterface(ENTITY_LABELS[value] ?? value)}</option>)}</select>
            <label className="sr-only" htmlFor="usage-entity-id">{translateInterface("Entity ID")}</label><input id="usage-entity-id" value={entityId} onChange={(event) => setEntityId(event.target.value)} placeholder={translateInterface("Optional exact ID")} /></div>
          {activeFilters > 0 && <button type="button" className="btn-quiet" onClick={clearFilters}><Icon name="x" size={16} />{translateInterface("Clear filters")}</button>}
        </div>
        {breakdown && <div className="table-wrap"><table className="data stack"><thead><tr><th>{translateInterface(ENTITY_LABELS[breakdown.group] ?? "Name")}</th><th className="r">{translateInterface("Requests")}</th><th className="r">{translateInterface("Success")}</th><th className="r">{translateInterface("Tokens in / out")}</th><th className="r">{translateInterface("Cost")}</th><th className="r">{translateInterface("Latency / TTFB")}</th></tr></thead>
          <tbody>{breakdown.items.length ? breakdown.items.map((row) => <tr key={row.id || "none"}><td className="lead">{row.id ? <button type="button" className="btn-quiet btn-sm row-filter" title={translateInterface("Show only these requests")} onClick={() => filterTo(breakdown.group, row.id!)}>{usageName(breakdown.group, row)}</button> : usageName(breakdown.group, row)}</td><td className="r" data-label={translateInterface("Requests")}>{format.number(row.requests)}</td><td className="r" data-label={translateInterface("Success")}>{metric(row.successRate, "%")}</td><td className="r" data-label={translateInterface("Tokens in / out")}>{row.inputTokens || row.outputTokens ? `${format.tokens(row.inputTokens)} / ${format.tokens(row.outputTokens)}` : "–"}</td><td className="r" data-label={translateInterface("Cost")}>{format.cost(row.totalCost)}</td><td className="r" data-label={translateInterface("Latency / TTFB")}>{metric(row.avgLatency)} / {metric(row.avgTtfb, " ms")}</td></tr>)
            : <tr><td colSpan={6} className="muted">{translateInterface("No matching usage.")}</td></tr>}</tbody></table></div>}
      </Section>
      {stats.recent.length > 0 && <Section id="recent" title={translateInterface("Recent requests")}><RecentActivity rows={stats.recent} /></Section>}
    </>}
  </div>;
}
