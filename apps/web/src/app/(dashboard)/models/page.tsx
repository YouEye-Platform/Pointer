"use client";
import { TableSkeleton, LoadingSkeleton } from "@/components/LoadingSkeleton";
import { usePointerTranslations, usePointerFormats } from "@/lib/i18n";


import Link from "next/link";
import { useCallback, useDeferredValue, useEffect, useRef, useState } from "react";
import { IconAvatar } from "@/components/IconAvatar";
import { ModelGroupStar } from "@/components/ModelGroupStar";
import { api, ApiError } from "@/lib/api";
import {
  benchmarkScore,
  type BenchmarkDescriptor,
  type CatalogListResponse,
  type CatalogModel,
} from "@/lib/catalog";
import type { GroupDetail, GroupSummary } from "@/lib/groups";
import { syncConnectedCatalog } from "@/lib/catalog-sync";
import { useModelKindLabel } from "@/components/ModelKindBadge";
import { chatMeasures, JOB_ORDER, kindOf, readsTokens, type ModelKind } from "@/lib/model-kind";
import { useProviderLabel } from "@/lib/provider-names";
import { EmptyState, Icon, PageHeader, StateWord, Switch } from "@/components/ui";
import { CapabilityTags } from "@/components/ModelBits";

type ViewMode = "table" | "grid";

export default function ModelsPage() {
  const translateInterface = usePointerTranslations();
  const format = usePointerFormats();

  const [data, setData] = useState<CatalogListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [connectionWarning, setConnectionWarning] = useState("");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [availability, setAvailability] = useState("available");
  const [capability, setCapability] = useState("");
  const [kind, setKind] = useState<ModelKind | "">("");
  const kindLabel = useModelKindLabel();
  const providerLabel = useProviderLabel();
  const [creator, setCreator] = useState("");
  const [provider, setProvider] = useState("");
  const [sort, setSort] = useState("recommended");
  const [order, setOrder] = useState("asc");
  const [page, setPage] = useState(1);
  const [view, setView] = useState<ViewMode>("table");
  const [benchmarks, setBenchmarks] = useState<string[]>([]);
  const benchmarkSelectionInitialized = useRef(false);
  const [groups, setGroups] = useState<GroupSummary[]>([]);
  const [defaultGroup, setDefaultGroup] = useState<GroupDetail | null>(null);
  const [groupError, setGroupError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [refreshNotice, setRefreshNotice] = useState("");
  async function refreshConnected() {
    setLoading(true);
    try {
      await syncConnectedCatalog(true);
      setConnectionWarning("");
    } catch {
      setConnectionWarning(translateInterface("Connected models could not be refreshed. Showing saved catalog data. Try again shortly."));
    } finally {
      setRefreshVersion(value => value + 1);
    }
  }
  async function refreshEvidence() {
    setRefreshing(true); setRefreshNotice("");
    try {
      const result = await api.post<{ results: Array<{ status: string; sourceId: string }> }>("/api/sources/refresh", {});
      const failed = result.results.filter(row => row.status === "error").map(row => row.sourceId);
      setRefreshNotice(failed.length ? translateInterface("Refreshed available evidence. Sources unavailable: {sources}. Previous evidence is retained.", {sources: failed.join(", ")}) : translateInterface("Model metadata and benchmark evidence refreshed."));
      setRefreshVersion(value => value + 1);
    } catch { setRefreshNotice(translateInterface("Evidence refresh failed.")); }
    finally { setRefreshing(false); }
  }

  const loadGroups = useCallback(async () => {
    setGroupError("");
    const selected = await api.get<GroupDetail>("/api/groups/default");
    const summaries = await api.get<GroupSummary[]>("/api/groups");
    setGroups(summaries.some((group) => group.id === selected.id)
      ? summaries
      : [{
        id: selected.id,
        name: selected.name,
        isDefault: true,
        position: selected.position,
        entryCount: selected.entries.length,
        enabledEntryCount: selected.entries.filter((entry) => entry.enabled).length,
        previewEntries: selected.entries.filter((entry) => entry.enabled).slice(0, 3),
        createdAt: selected.createdAt,
      }, ...summaries]);
    setDefaultGroup(selected);
  }, []);

  useEffect(() => {
    loadGroups().catch((reason) => {
      setGroups([]);
      setDefaultGroup(null);
      setGroupError(reason instanceof ApiError ? reason.message : "Model group controls are unavailable");
    });
  }, [loadGroups]);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams({ page: String(page), pageSize: "50", availability, sort, order });
    if (deferredSearch.trim()) params.set("search", deferredSearch.trim());
    if (capability) params.set("capability", capability);
    if (kind) params.set("kind", kind);
    if (creator) params.set("creator", creator);
    if (provider) params.set("provider", provider);
    setLoading(true);
    setError("");
    // Existing/migrated engine connections can predate their catalog binding.
    // Repair that projection before filtering by availability; retain the last
    // catalog and a visible warning if discovery is temporarily unavailable.
    syncConnectedCatalog().then(() => {
      if (!cancelled) setConnectionWarning("");
    }).catch(() => {
      if (!cancelled) setConnectionWarning(translateInterface("Connected models could not be refreshed. Showing saved catalog data. Use Refresh models to try again."));
    }).then(() => api.get<CatalogListResponse>(`/api/catalog?${params}`)).then((result) => {
      if (!cancelled) {
        setData(result);
        if (!benchmarkSelectionInitialized.current) {
          setBenchmarks((result.benchmarkDescriptors ?? []).filter((item) => item.defaultVisible).map((item) => item.id));
          benchmarkSelectionInitialized.current = true;
        }
      }
    }).catch(() => {
      if (!cancelled) setError(translateInterface("Failed to load models"));
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [deferredSearch, availability, capability, kind, creator, provider, sort, order, page, refreshVersion]);

  useEffect(() => setPage(1), [deferredSearch, availability, capability, kind, creator, provider, sort, order]);

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const sourceProblems = data?.sources.filter((source) => source.stale || source.status === "error") ?? [];
  const benchmarkDescriptors = data?.benchmarkDescriptors ?? [];
  // The benchmarks, tools and vision are about chat; another type shows what fits it.
  const measured = chatMeasures(kind);
  const selectedDescriptors = !measured ? [] : benchmarks
    .map((id) => benchmarkDescriptors.find((descriptor) => descriptor.id === id))
    .filter((descriptor): descriptor is BenchmarkDescriptor => Boolean(descriptor));
  function chooseKind(next: ModelKind | "") {
    setKind(next);
    if (!chatMeasures(next)) setCapability("");
    if ((!chatMeasures(next) && sort.startsWith("benchmark:")) || (!readsTokens(next) && sort === "context")) { setSort("recommended"); setOrder("asc"); }
  }
  const sortChoice = <select id="sort-models" value={sort} onChange={(event) => {
            const nextSort = event.target.value;
            setSort(nextSort);
            if (nextSort === "recommended") setOrder("asc");
            else if (nextSort.startsWith("benchmark:")) setOrder("desc");
          }}>
            <option value="recommended">{translateInterface("Recommended")}</option>
            <option value="newest">{translateInterface("Newest release")}</option>
            <option value="name">{translateInterface("Name")}</option>
            <option value="price">{translateInterface("Input price")}</option>
            {readsTokens(kind) && <option value="context">{translateInterface("Context")}</option>}
            <option value="providers">{translateInterface("Provider count")}</option>
            {measured && benchmarkDescriptors.map((benchmark) => <option key={benchmark.id} value={`benchmark:${benchmark.id}`}>{benchmark.label}</option>)}
          </select>;
  const filtered = Boolean(search.trim() || capability || kind || creator || provider);
  return (
    <div className="page models">
      <PageHeader title={translateInterface("Models")} description={translateInterface("Explore models across providers and add your choices to groups.")}
        actions={<>
          <button type="button" disabled={loading} onClick={() => void refreshConnected()}><Icon name="refresh" size={16} />{loading ? translateInterface("Loading models…") : translateInterface("Refresh models")}</button>
          <div className="seg" role="group" aria-label={translateInterface("Model view")}>
            <button type="button" aria-pressed={view === "table"} onClick={() => setView("table")}>{translateInterface("Table")}</button>
            <button type="button" aria-pressed={view === "grid"} onClick={() => setView("grid")}>{translateInterface("Grid")}</button>
          </div></>} />

      {sourceProblems.length > 0 && (
        <div className="notice warning" role="status"><Icon name="warn" /><div>
          <strong>{translateInterface("Partial or stale source data.")}</strong>
          <span>{sourceProblems.map((source) => `${source.sourceId}${source.error ? `: ${source.error.message}` : ` (${translateInterface("stale")})`}`).join("; ")}</span>
        </div></div>
      )}
      {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
      {connectionWarning && <div className="notice warning" role="status"><Icon name="warn" /><div>{connectionWarning}</div></div>}
      {groupError && <div className="notice warning" role="alert"><Icon name="warn" /><div><span>{translateInterface("Model group controls are unavailable:")} {groupError}</span><button className="btn-sm" onClick={() => void loadGroups()}>{translateInterface("Retry")}</button></div></div>}

      <section className="section models-filters" aria-label={translateInterface("Filter and group")}>
        <div className="toolbar">
          <div className="search-input grow"><Icon name="search" /><label className="sr-only" htmlFor="model-search">{translateInterface("Find a model")}</label>
            <input id="model-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={translateInterface("Find a model")} /></div>
          <label className="filter"><span>{translateInterface("Type")}</span><select id="kind-filter" value={kind} onChange={(event) => chooseKind(event.target.value as ModelKind | "")}>
            <option value="">{translateInterface("Any type")}</option>
            {JOB_ORDER.map((value) => <option key={value} value={value}>{kindLabel(value)}</option>)}
          </select></label>
          <label className="filter"><span>{translateInterface("Creator")}</span><select id="creator-filter" value={creator} onChange={(event) => setCreator(event.target.value)}><option value="">{translateInterface("Any creator")}</option>{data?.facets.creators.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
          <label className="filter"><span>{translateInterface("Provider")}</span><select id="provider-filter" value={provider} onChange={(event) => setProvider(event.target.value)}><option value="">{translateInterface("Any provider")}</option>{data?.facets.providers.filter((value) => availability === "all" || value.available).map((value) => <option key={value.id} value={value.id}>{providerLabel(value.name)}</option>)}</select></label>
          {measured && <label className="filter"><span>{translateInterface("Capability")}</span><select id="capability-filter" value={capability} onChange={(event) => setCapability(event.target.value)}>
            <option value="">{translateInterface("Any capability")}</option>
            <option value="tools">{translateInterface("Tools")}</option>
            <option value="vision">{translateInterface("Vision")}</option>
            <option value="reasoning">{translateInterface("Reasoning")}</option>
            <option value="streaming">{translateInterface("Streaming")}</option>
          </select></label>}
        </div>
        <div className="toolbar models-subbar">
          <Switch checked={availability === "all"} onChange={checked => setAvailability(checked ? "all" : "available")} label={translateInterface("Show all models")} />
          {data && <p className="result-line" aria-live="polite">{availability === "available"
            ? translateInterface("{value0} models from your providers", { value0: data.total })
            : translateInterface("{value0} models in the full catalog", { value0: data.total })}</p>}
          <span className="grow" />
          <div className="filter"><label htmlFor="sort-models"><span>{translateInterface("Sort")}</span></label>{sortChoice}
            <button type="button" className="icon-button" disabled={sort === "recommended"} onClick={() => setOrder(order === "asc" ? "desc" : "asc")} aria-label={translateInterface("Sort {value0}", { value0: order === "asc" ? translateInterface("descending") : translateInterface("ascending") })} title={order === "asc" ? translateInterface("Ascending") : translateInterface("Descending")}><Icon name={order === "asc" ? "up" : "down"} size={16} /></button></div>
          {measured && <details className="disclosure benchmark-picker">
            <summary>{translateInterface("Benchmark columns")}<Icon name="chevron" size={16} /></summary>
            <fieldset className="disclosure-body benchmark-choices">
              <legend className="sr-only">{translateInterface("Benchmark columns")}</legend>
              {benchmarkDescriptors.map((benchmark) => (
                <label key={benchmark.id} className="check" title={benchmark.description}>
                  <input type="checkbox" checked={benchmarks.includes(benchmark.id)} onChange={() => setBenchmarks((current) => current.includes(benchmark.id) ? current.filter((item) => item !== benchmark.id) : [...current, benchmark.id])} />
                  <span>{benchmark.label}</span>
                </label>
              ))}
              <button type="button" className="btn-quiet btn-sm" disabled={refreshing} onClick={() => void refreshEvidence()}><Icon name="refresh" size={16} />{refreshing ? translateInterface("Refreshing evidence…") : translateInterface("Refresh benchmarks and metadata")}</button>
            </fieldset>
          </details>}
        </div>
        {refreshNotice && <div className="notice" role="status"><Icon name="info" /><div>{refreshNotice}</div></div>}
      </section>

      {loading && !data ? <ModelSkeleton view={view} kind={kind} benchmarks={selectedDescriptors} /> : data?.items.length === 0 ? (
        <EmptyState icon="box" title={translateInterface("No matching models")} actions={<>{filtered && <button type="button" onClick={() => { setSearch(""); setCapability(""); setKind(""); setCreator(""); setProvider(""); }}>{translateInterface("Clear filters")}</button>}{availability === "available" && <button type="button" onClick={() => setAvailability("all")}>{translateInterface("Show all models")}</button>}<Link className="btn btn-primary" href="/providers">{translateInterface("Manage providers")}</Link></>}>
          <p>{translateInterface("Change the filters, or connect a provider to make its models available.")}</p></EmptyState>
      ) : view === "grid" ? (
        <div className={`model-grid ${loading ? "is-refreshing" : ""}`}>{data?.items.map((model) => <ModelCard key={model.id} model={model} kind={kind} benchmarks={selectedDescriptors} groups={groups} defaultGroup={defaultGroup} onChanged={loadGroups} />)}</div>
      ) : (
        <div className={`table-wrap ${loading ? "is-refreshing" : ""}`}>
          <table className="data stack model-table">
            <thead><tr><th>{translateInterface("Model")}</th>{columns(kind).map((column) => <th key={column} className={column === "Type" || column === "Capabilities" ? undefined : "r"}>{translateInterface(column)}</th>)}{selectedDescriptors.map((benchmark) => <th className="r" key={benchmark.id}>{benchmark.label}</th>)}</tr></thead>
            <tbody>{data?.items.map((model) => <ModelRow key={model.id} model={model} kind={kind} benchmarks={selectedDescriptors} groups={groups} defaultGroup={defaultGroup} onChanged={loadGroups} />)}</tbody>
          </table>
        </div>
      )}

      {pages > 1 && <nav className="pager" aria-label={translateInterface("Model pages")}>
        <button type="button" disabled={page <= 1 || loading} onClick={() => setPage((current) => current - 1)}><Icon name="left" size={16} />{translateInterface("Previous")}</button>
        <span className="result-line">{translateInterface("Page {page} of {pages} ({count} models)", {page: format.number(page), pages: format.number(pages), count: data?.total ?? 0})}</span>
        <button type="button" disabled={page >= pages || loading} onClick={() => setPage((current) => current + 1)}>{translateInterface("Next")}<Icon name="right" size={16} /></button>
      </nav>}
    </div>
  );
}

/** The table's columns for the chosen type, by their English headings. */
const columns = (kind: ModelKind | "") => [...(kind === "" ? ["Type"] : chatMeasures(kind) ? ["Capabilities"] : []),
  ...(readsTokens(kind) ? ["Context", "Input / output"] : []), "Providers"];

function ModelIdentity({ model, groups, defaultGroup, onChanged }: { model: CatalogModel; groups: GroupSummary[]; defaultGroup: GroupDetail | null; onChanged: () => Promise<void> }) {
  const translateInterface = usePointerTranslations();
  return <div className="model-identity"><ModelGroupStar model={model} groups={groups} defaultGroup={defaultGroup} onChanged={onChanged} /><IconAvatar iconKey={model.modelIconKey ?? model.creatorIconKey} name={model.name} size={24} />
    <span className="cell-main"><Link href={`/models/${encodeURIComponent(model.slug)}`}><strong>{model.name}</strong></Link><small>{model.creator && model.releasedAt ? translateInterface("{creator}, released {date}", {creator: model.creator, date: new Date(model.releasedAt).toLocaleDateString(translateInterface.locale)}) : model.releasedAt ? translateInterface("Released {date}", {date: new Date(model.releasedAt).toLocaleDateString(translateInterface.locale)}) : model.creator}</small></span></div>;
}

function ModelRow({ model, kind, benchmarks, groups, defaultGroup, onChanged }: { model: CatalogModel; kind: ModelKind | ""; benchmarks: BenchmarkDescriptor[]; groups: GroupSummary[]; defaultGroup: GroupDetail | null; onChanged: () => Promise<void> }) {
  const translateInterface = usePointerTranslations();
  const format = usePointerFormats();
  const kindLabel = useModelKindLabel();
  const own = kindOf(model), reads = readsTokens(own), chats = chatMeasures(own);
  // A type's cell stays empty where the measure says nothing about it.
  const priced = model.referencePricing.input != null || model.referencePricing.output != null;
  const cells: Record<string, React.ReactNode> = {
    Type: <span className="cell-main"><span>{kindLabel(own)}</span>{chats && <small><CapabilityTags capabilities={model.capabilities} /></small>}</span>,
    Capabilities: <CapabilityTags capabilities={model.capabilities} />,
    Context: reads && (chats || model.contextWindow != null) ? format.tokens(model.contextWindow) : null,
    "Input / output": priced ? <span>{format.price(model.referencePricing.input)}{chats && <span className="muted"> / {format.price(model.referencePricing.output)}</span>}</span> : reads ? <span className="muted">{translateInterface("Not listed")}</span> : null,
    Providers: model.available ? <StateWord tone="success">{translateInterface("{available} of {total}", {available: format.number(model.availableProviderCount), total: format.number(model.providerCount)})}</StateWord> : <span className="muted">{translateInterface("{available} of {total}", {available: format.number(model.availableProviderCount), total: format.number(model.providerCount)})}</span>,
  };
  return <tr className={model.available ? "" : "off"}><td className="lead"><ModelIdentity model={model} groups={groups} defaultGroup={defaultGroup} onChanged={onChanged} /></td>
    {columns(kind).map((column) => <td key={column} className={column === "Type" || column === "Capabilities" ? undefined : column === "Input / output" ? "r nowrap" : "r"} data-label={translateInterface(column)}>{cells[column]}</td>)}
    {benchmarks.map((benchmark) => <td className="r" data-label={benchmark.label} key={benchmark.id}>{chats && benchmarkScore(model.benchmarks.find((item) => item.benchmarkId === benchmark.id))}</td>)}</tr>;
}

function ModelCard({ model, kind, benchmarks, groups, defaultGroup, onChanged }: { model: CatalogModel; kind: ModelKind | ""; benchmarks: BenchmarkDescriptor[]; groups: GroupSummary[]; defaultGroup: GroupDetail | null; onChanged: () => Promise<void> }) {
  const translateInterface = usePointerTranslations();
  const format = usePointerFormats();

  const kindLabel = useModelKindLabel();
  const own = kindOf(model), reads = readsTokens(own), chats = chatMeasures(own);
  return <article className="panel model-card"><ModelIdentity model={model} groups={groups} defaultGroup={defaultGroup} onChanged={onChanged} /><p className="model-description">{model.description || translateInterface("Provider-discovered model with no reference description.")}</p>{chats && <CapabilityTags capabilities={model.capabilities} />}
    <dl className="facts">{!kind && <div><dt>{translateInterface("Type")}</dt><dd>{kindLabel(own)}</dd></div>}{reads && (chats || model.contextWindow != null) && <div><dt>{translateInterface("Context")}</dt><dd>{format.tokens(model.contextWindow)}</dd></div>}<div><dt>{translateInterface("Providers")}</dt><dd>{translateInterface("{available} available / {total}", {available: format.number(model.availableProviderCount), total: format.number(model.providerCount)})}</dd></div>{(chats || model.referencePricing.input != null) && <div><dt>{translateInterface("Input price")}</dt><dd>{format.price(model.referencePricing.input)}</dd></div>}
    {chats && benchmarks.map((benchmark) => <div key={benchmark.id}><dt>{benchmark.label}</dt><dd>{benchmarkScore(model.benchmarks.find((item) => item.benchmarkId === benchmark.id))}</dd></div>)}</dl></article>;
}

function ModelSkeleton({ view, kind, benchmarks }: { view: "table" | "grid"; kind: ModelKind | ""; benchmarks: BenchmarkDescriptor[] }) {
  const translateInterface = usePointerTranslations();
  if (view === "table") return <TableSkeleton label={translateInterface("Loading models")} columns={[translateInterface("Model"), ...columns(kind).map((column) => translateInterface(column)), ...benchmarks.map(item => item.label)]} rows={8} />;
  return <LoadingSkeleton label={translateInterface("Loading models")}><div className="model-grid">{Array.from({ length: 8 }, (_, index) => <div className="skeleton-card" key={index}><span className="skeleton line wide" /><span className="skeleton line" /><span className="skeleton block" /></div>)}</div></LoadingSkeleton>;
}
