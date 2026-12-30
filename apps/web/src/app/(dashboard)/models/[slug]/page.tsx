"use client";
import { DetailSkeleton } from "@/components/LoadingSkeleton";
import { usePointerTranslations, usePointerFormats } from "@/lib/i18n";


import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { IconAvatar } from "@/components/IconAvatar";
import { api } from "@/lib/api";
import { benchmarkScore, type CatalogDetailResponse } from "@/lib/catalog";
import type { StatsResponse } from "@/lib/stats";
import { Confidence, EmptyState, Icon, PageHeader, Section, Stat, Stats, StateWord } from "@/components/ui";
import { useAppProviderIcons } from "@/lib/app-provider-icons";
import { useProviderLabel } from "@/lib/provider-names";
import { testPath } from "@/lib/test-model";
import { useJobPurpose, useModelKindLabel } from "@/components/ModelKindBadge";
import { chatMeasures, kindOf, readsTokens } from "@/lib/model-kind";

const CAPABILITY_NAMES: Record<string, string> = { tools: "Tools", vision: "Vision", reasoning: "Reasoning", streaming: "Streaming" };

export default function ModelDetailPage() {
  const translateInterface = usePointerTranslations();
  const providerLabel = useProviderLabel();
  const kindLabel = useModelKindLabel();
  const purpose = useJobPurpose();
  const format = usePointerFormats();
  const { metric } = format;

  const params = useParams<{ slug: string }>();
  const [model, setModel] = useState<CatalogDetailResponse | null>(null);
  const icons = useAppProviderIcons(model);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [stats, setStats] = useState<StatsResponse | null>(null);
  const [statsWarning, setStatsWarning] = useState("");

  useEffect(() => {
    let cancelled = false;
    const slug = decodeURIComponent(params.slug);
    setLoading(true);
    setError("");
    setStats(null);
    setStatsWarning("");
    api.get<CatalogDetailResponse>(`/api/catalog/detail?slug=${encodeURIComponent(slug)}`).then(async (result) => {
      if (!cancelled) setModel(result);
      try {
        const performance = await api.get<StatsResponse>(`/api/stats/summary?days=30&model=${encodeURIComponent(result.id)}`);
        if (!cancelled) setStats(performance);
      } catch {
        if (!cancelled) setStatsWarning(translateInterface("Observed performance is unavailable. Model details are still shown. Reload to try again."));
      }
    }).catch(() => {
      if (!cancelled) setError(translateInterface("Failed to load model"));
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [params.slug]);

  if (loading) return <DetailSkeleton label={translateInterface("Loading model")} kind="model" />;
  if (error || !model) return <div className="page"><PageHeader back={{ href: "/models", label: translateInterface("Back to models") }} title={translateInterface("Model")} />
    <EmptyState icon="box" title={error || translateInterface("Model not found")} actions={<Link className="btn" href="/models">{translateInterface("Back to models")}</Link>}><p>{translateInterface("The catalog may have changed. Search the models list again.")}</p></EmptyState></div>;

  const descriptor = (id: string) => model.benchmarkDescriptors.find((item) => item.id === id);
  const capabilities = Object.entries(model.capabilities);
  const kind = kindOf(model), chats = chatMeasures(kind);
  const does = [kind, ...(model.alsoKinds ?? [])];
  return (
    <div className="page model-page">
      <PageHeader back={{ href: "/models", label: translateInterface("Back to models") }}
        leading={<IconAvatar iconKey={model.modelIconKey ?? model.creatorIconKey} name={model.name} size={48} />}
        title={model.name}
        actions={model.available ? <Link className="btn" href={testPath({ kind, model: model.id })}><Icon name="flask" size={16} />{translateInterface("Test model")}</Link> : undefined}
        meta={<span className="page-meta">{model.available ? <StateWord tone="success">{translateInterface("{value0} available", { value0: model.availableProviderCount })}</StateWord> : <StateWord>{translateInterface("Not currently available")}</StateWord>}
          <span className="muted">{model.creator || translateInterface("Unknown creator")}</span>
          {model.releasedAt && <span className="muted">{translateInterface("Released {date}", {date: new Date(model.releasedAt).toLocaleDateString(translateInterface.locale)})}</span>}
          <code className="muted">{model.id}</code></span>}
        description={model.description || (model.metadataSource === "benchmark"
          ? translateInterface("No provider or reference description is available for this benchmark-only model.")
          : translateInterface("No reference description is currently available for this provider-discovered model."))} />

      <Stats label={translateInterface("Model specifications")}>
        <Stat label={translateInterface("Type")} value={kindLabel(kind)} note={purpose(kind)} />
        {(chats || (readsTokens(kind) && model.contextWindow != null)) && <Stat label={translateInterface("Context")} value={format.tokens(model.contextWindow)} note={translateInterface("Tokens it can read at once")} />}
        {chats && <Stat label={translateInterface("Max output")} value={format.tokens(model.maxOutput)} note={translateInterface("Tokens it can write in one answer")} />}
        {(chats || model.referencePricing.input != null) && <Stat label={translateInterface("Reference input")} value={format.price(model.referencePricing.input)} note={translateInterface("/ 1M tokens")} />}
        {(chats || model.referencePricing.output != null) && <Stat label={translateInterface("Reference output")} value={format.price(model.referencePricing.output)} note={translateInterface("/ 1M tokens")} />}
      </Stats>

      <Section title={translateInterface("In your household, last 30 days")} description={translateInterface("Measured from requests your apps and tests sent to this model.")}>
        {statsWarning && <div className="notice warning" role="status"><Icon name="warn" /><div>{statsWarning}</div></div>}
        {stats ? stats.sample.requests === 0 ? <p className="help">{translateInterface("No requests to this model yet. Try it on the Test page, or add it to a group your apps use.")}</p> : <div className="stats compact" role="group" aria-label={translateInterface("Observed model performance")}>
          <Stat label={translateInterface("Observed requests")} value={format.number(stats.sample.requests)} note={<Confidence level={stats.sample.confidence} />} />
          <Stat label={translateInterface("Success")} value={metric(stats.totals.successRate, "%")} />
          <Stat label={translateInterface("Latency p50")} value={metric(stats.latency.p50, " ms")} />
          <Stat label={translateInterface("Throughput")} value={metric(stats.throughput.avg, " t/s")} note={translateInterface("{count} samples", {count: stats.throughput.samples})} />
        </div> : !statsWarning && <p className="help" role="status">{translateInterface("Loading measurements…")}</p>}
      </Section>

      <div className="two-col">
        <Section title={translateInterface("Providers and pricing")} description={chats || model.providers.some(provider => provider.pricing.input != null) ? translateInterface("Where this model can run, and the listed price per million tokens.") : translateInterface("Where this model can run.")}>
          {model.providers.length === 0 ? <p className="help">{translateInterface("No provider currently lists this benchmark-only model.")}</p> : <ul className="list">{model.providers.map((provider) => (
            <li key={`${provider.providerId}:${provider.rawModelId}`} className={`list-row wide ${provider.available ? "" : "off"}`}>
              <span className="row-lead"><IconAvatar iconKey={provider.providerIconKey} src={icons.get(provider.providerId)} name={providerLabel(provider.providerName)} /></span>
              <span className="row-main"><Link href={`/providers/${encodeURIComponent(provider.providerName)}`}><strong>{providerLabel(provider.providerName)}</strong></Link><code className="row-sub">{provider.rawModelId}</code></span>
              <span className="row-meta">{chats && (provider.pricing.input != null || provider.pricing.output != null) ? translateInterface("{input} in, {output} out", {input: format.price(provider.pricing.input), output: format.price(provider.pricing.output)}) : provider.pricing.input != null ? format.price(provider.pricing.input) : null}</span>
              <span className="row-end">{provider.available ? <StateWord tone="success">{translateInterface("Available")}</StateWord> : <StateWord>{translateInterface("Provider not added")}</StateWord>}</span>
            </li>
          ))}</ul>}
        </Section>

        <div className="stack">
          <Section title={translateInterface("What it supports")}>
            <ul className="capability-list">{does.map(job => <li key={`job-${job}`}><Icon name="check" size={16} className="success" /><span>{kindLabel(job)}</span><span className="muted">{translateInterface("supported")}</span></li>)}{chats && capabilities.map(([name, enabled]) => <li key={name}><Icon name={enabled ? "check" : "x"} size={16} className={enabled ? "success" : "muted"} /><span>{CAPABILITY_NAMES[name] ? translateInterface(CAPABILITY_NAMES[name]) : name}</span><span className="muted">{enabled ? translateInterface("supported") : translateInterface("not supported")}</span></li>)}</ul>
          </Section>
          <Section title={translateInterface("Aliases and sources")} description={model.metadataFetchedAt ? translateInterface("Catalog metadata refreshed {date}", {date: new Date(model.metadataFetchedAt).toLocaleString(translateInterface.locale)}) : undefined}>
            {model.aliases.length === 0 ? <p className="help">{translateInterface("No other names for this model.")}</p> : <dl className="facts lines">{model.aliases.map((alias) => <div key={`${alias.source}:${alias.alias}`}><dt>{alias.source}</dt><dd><code>{alias.alias}</code></dd></div>)}</dl>}
          </Section>
        </div>
      </div>

      {(chats || model.benchmarks.length > 0) && <Section title={translateInterface("Benchmarks, side by side")} description={translateInterface("Each score as its source publishes it. Pointer does not blend them into one number.")}>
        {model.benchmarks.length === 0 ? <EmptyState icon="chart" title={translateInterface("No benchmarks yet")}><p>{translateInterface("No approved benchmark has matched this model.")}</p></EmptyState> : <div className="benchmark-grid">{model.benchmarks.map((benchmark) => (
          <article className="panel benchmark-card" key={`${benchmark.benchmarkId}:${benchmark.sourceModel}`}>
            <div className="spread">
              <h3>{descriptor(benchmark.benchmarkId)?.label ?? benchmark.presentation.label}</h3>
              <strong className="benchmark-score">{benchmarkScore(benchmark)}</strong>
            </div>
            <code className="muted">{benchmark.sourceModel}</code>
            <dl>{Object.entries(benchmark.metrics).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value === null ? "-" : String(value)}</dd></div>)}</dl>
            <footer className="muted">
              <span>{descriptor(benchmark.benchmarkId)?.attribution ?? benchmark.provenance.license}</span>
              <time dateTime={benchmark.fetchedAt}>{new Date(benchmark.fetchedAt).toLocaleDateString(translateInterface.locale)}</time>
            </footer>
          </article>
        ))}</div>}
      </Section>}
    </div>
  );
}
