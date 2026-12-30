"use client";
import { usePointerTranslations, usePointerFormats } from "@/lib/i18n";
import { TableSkeleton } from "@/components/LoadingSkeleton";
import { useState } from "react";
import { api } from "@/lib/api";
import { Confidence, Icon, Section } from "@/components/ui";
import { useProviderLabel } from "@/lib/provider-names";
import type { TestModelTargetsResponse } from "@/lib/test-model";

interface CompareResponse { kind: string; entities: Array<{ id: string; requests: number; confidence: string; successRate: number | null; avgLatency: number | null; p95Latency: number | null; avgTtfb: number | null; avgTokensPerSecond: number | null; totalCost: number | null }> }
const MOST = 5;
/** Up to five models or providers, by what was recorded of them. */
export function RecordedComparison({ targets }: { targets: TestModelTargetsResponse }) {
  const translateInterface = usePointerTranslations();
  const format = usePointerFormats();
  const { metric } = format;
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState("models"); const [ids, setIds] = useState<string[]>([]); const [days, setDays] = useState(30); const [data, setData] = useState<CompareResponse | null>(null); const [error, setError] = useState("");
  const providerLabel = useProviderLabel();
  // An id with a comma could not be told apart in the request.
  const choices = (kind === "models" ? targets.models.map(model => ({ id: model.id, name: model.name })) : targets.providers.map(provider => ({ id: provider.id, name: providerLabel(provider.name) })))
    .filter(choice => !choice.id.includes(",")).sort((left, right) => left.name.localeCompare(right.name, translateInterface.locale));
  const nameOf = (id: string) => choices.find(choice => choice.id === id)?.name ?? id;
  async function compare() { if (!ids.length) return setError(translateInterface("Choose what to compare first.")); setError(""); setBusy(true); setData(null); try { setData(await api.get<CompareResponse>(`/api/stats/compare?${kind}=${encodeURIComponent(ids.join(","))}&days=${days}`)); } catch { setError(translateInterface("Compare failed")); } finally { setBusy(false); } }
  return <Section title={translateInterface("Recorded comparison")} description={translateInterface("Up to five models or providers. Low sample confidence is shown explicitly.")}>
    <form className="inline-form" onSubmit={(event) => { event.preventDefault(); void compare(); }}>
      <div className="field narrow"><label htmlFor="compare-kind">{translateInterface("Entity type")}</label><select id="compare-kind" value={kind} disabled={busy} onChange={(event) => { setKind(event.target.value); setIds([]); setData(null); }}><option value="models">{translateInterface("Models")}</option><option value="providers">{translateInterface("Providers")}</option></select></div>
      <div className="field"><label htmlFor="compare-add">{translateInterface(kind === "models" ? "Add a model" : "Add a provider")}</label><select id="compare-add" value="" disabled={busy || ids.length >= MOST} onChange={(event) => { const id = event.target.value; if (id) setIds(list => [...list, id]); }}><option value="">{ids.length >= MOST ? translateInterface("Five is the most") : translateInterface("Choose…")}</option>{choices.filter(choice => !ids.includes(choice.id)).map(choice => <option key={choice.id} value={choice.id}>{choice.name}</option>)}</select></div>
      <div className="field narrow"><label htmlFor="compare-range">{translateInterface("Range")}</label><select id="compare-range" value={days} disabled={busy} onChange={(event) => setDays(Number(event.target.value))}>{[1,7,30,90].map((value) => <option key={value} value={value}>{translateInterface("{count} days", {count: value})}</option>)}</select></div>
      <button disabled={busy || !ids.length}>{busy ? translateInterface("Comparing…") : translateInterface("Compare recorded usage")}</button>
    </form>
    {ids.length > 0 && <ul className="compare-chosen" aria-label={translateInterface("Chosen to compare")}>{ids.map(id => <li key={id}><span>{nameOf(id)}</span><button type="button" className="icon-button" disabled={busy} aria-label={translateInterface("Remove {value0}", { value0: nameOf(id) })} onClick={() => setIds(list => list.filter(row => row !== id))}><Icon name="x" size={16} /></button></li>)}</ul>}
    {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
    {busy && <TableSkeleton label={translateInterface("Loading recorded comparison")} columns={[translateInterface("Name"), translateInterface("Samples"), translateInterface("Success"), translateInterface("Latency avg / p95"), translateInterface("TTFB"), translateInterface("Throughput"), translateInterface("Cost")]} />}
    {data && <div className="table-wrap"><table className="data stack"><thead><tr><th>{translateInterface("Name")}</th><th className="r">{translateInterface("Samples")}</th><th className="r">{translateInterface("Success")}</th><th className="r">{translateInterface("Latency avg / p95")}</th><th className="r">{translateInterface("TTFB")}</th><th className="r">{translateInterface("Throughput")}</th><th className="r">{translateInterface("Cost")}</th></tr></thead><tbody>{data.entities.map((item) => <tr key={item.id}><td className="lead">{nameOf(item.id)}</td><td className="r" data-label={translateInterface("Samples")}><span>{format.number(item.requests)} <Confidence level={item.confidence} /></span></td><td className="r" data-label={translateInterface("Success")}>{metric(item.successRate, "%")}</td><td className="r" data-label={translateInterface("Latency avg / p95")}>{metric(item.avgLatency, " ms")} / {metric(item.p95Latency, " ms")}</td><td className="r" data-label={translateInterface("TTFB")}>{metric(item.avgTtfb, " ms")}</td><td className="r" data-label={translateInterface("Throughput")}>{metric(item.avgTokensPerSecond, " t/s")}</td><td className="r" data-label={translateInterface("Cost")}>{format.price(item.totalCost, 4)}</td></tr>)}</tbody></table></div>}
  </Section>;
}
