"use client";
import { usePointerTranslations, usePointerFormats } from "@/lib/i18n";
import { TableSkeleton } from "@/components/LoadingSkeleton";
import { useState } from "react";
import { api, ApiError } from "@/lib/api";
import { Confidence, Icon, Section } from "@/components/ui";

interface CompareResponse { kind: string; entities: Array<{ id: string; requests: number; confidence: string; successRate: number | null; avgLatency: number | null; p95Latency: number | null; avgTtfb: number | null; avgTokensPerSecond: number | null; totalCost: number | null }> }
export function RecordedComparison() {
  const translateInterface = usePointerTranslations();
  const format = usePointerFormats();
  const { metric } = format;
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState("models"); const [ids, setIds] = useState(""); const [days, setDays] = useState(30); const [data, setData] = useState<CompareResponse | null>(null); const [error, setError] = useState("");
  async function compare() { const values = ids.split(",").map((value) => value.trim()).filter(Boolean); if (!values.length || values.length > 5) return setError(translateInterface("Enter one to five comma-separated IDs.")); setError(""); setBusy(true); setData(null); try { setData(await api.get<CompareResponse>(`/api/stats/compare?${kind}=${encodeURIComponent(values.join(","))}&days=${days}`)); } catch (reason) { setError(translateInterface("Compare failed")); } finally { setBusy(false); } }
  return <Section title={translateInterface("Recorded comparison")} description={translateInterface("Up to five models or providers. Low sample confidence is shown explicitly.")}>
    <form className="inline-form" onSubmit={(event) => { event.preventDefault(); void compare(); }}>
      <div className="field narrow"><label htmlFor="compare-kind">{translateInterface("Entity type")}</label><select id="compare-kind" value={kind} disabled={busy} onChange={(event) => setKind(event.target.value)}><option value="models">{translateInterface("Models")}</option><option value="providers">{translateInterface("Providers")}</option></select></div>
      <div className="field"><label htmlFor="compare-ids">{translateInterface("IDs, comma separated")}</label><input id="compare-ids" value={ids} disabled={busy} onChange={(event) => setIds(event.target.value)} placeholder={kind === "models" ? "openai/gpt-5, anthropic/claude..." : "openrouter, anthropic"} /></div>
      <div className="field narrow"><label htmlFor="compare-range">{translateInterface("Range")}</label><select id="compare-range" value={days} disabled={busy} onChange={(event) => setDays(Number(event.target.value))}>{[1,7,30,90].map((value) => <option key={value} value={value}>{translateInterface("{count} days", {count: value})}</option>)}</select></div>
      <button disabled={busy}>{busy ? translateInterface("Comparing…") : translateInterface("Compare recorded usage")}</button>
    </form>
    {error && <div className="notice danger" role="alert"><Icon name="fail" /><div>{error}</div></div>}
    {busy && <TableSkeleton label={translateInterface("Loading recorded comparison")} columns={[translateInterface("ID"), translateInterface("Samples"), translateInterface("Success"), translateInterface("Latency avg / p95"), translateInterface("TTFB"), translateInterface("Throughput"), translateInterface("Cost")]} />}
    {data && <div className="table-wrap"><table className="data stack"><thead><tr><th>{translateInterface("ID")}</th><th className="r">{translateInterface("Samples")}</th><th className="r">{translateInterface("Success")}</th><th className="r">{translateInterface("Latency avg / p95")}</th><th className="r">{translateInterface("TTFB")}</th><th className="r">{translateInterface("Throughput")}</th><th className="r">{translateInterface("Cost")}</th></tr></thead><tbody>{data.entities.map((item) => <tr key={item.id}><td className="lead"><code>{item.id}</code></td><td className="r" data-label={translateInterface("Samples")}><span>{format.number(item.requests)} <Confidence level={item.confidence} /></span></td><td className="r" data-label={translateInterface("Success")}>{metric(item.successRate, "%")}</td><td className="r" data-label={translateInterface("Latency avg / p95")}>{metric(item.avgLatency, " ms")} / {metric(item.p95Latency, " ms")}</td><td className="r" data-label={translateInterface("TTFB")}>{metric(item.avgTtfb, " ms")}</td><td className="r" data-label={translateInterface("Throughput")}>{metric(item.avgTokensPerSecond, " t/s")}</td><td className="r" data-label={translateInterface("Cost")}>{format.price(item.totalCost, 4)}</td></tr>)}</tbody></table></div>}
  </Section>;
}
