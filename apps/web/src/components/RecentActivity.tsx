
import { usePointerTranslations, usePointerFormats } from "@/lib/i18n";
import { usageAmount, type StatsResponse } from "@/lib/stats";
import { kindOf } from "@/lib/model-kind";
import { useModelKindLabel } from "./ModelKindBadge";
import { StateWord } from "./ui";
import { useProviderLabel } from "@/lib/provider-names";
import { outcomeWords, sourceWord, usageProvider } from "@/lib/usage-words";

/** Recent requests: when, which model, how it went, and what it cost. A card per request on phones. */
export function RecentActivity({ rows }: { rows: StatsResponse["recent"] }) {
  const translateInterface = usePointerTranslations();
  const format = usePointerFormats();
  const { metric } = format;
  const providerLabel = useProviderLabel();
  const providerWord = (id: string, name: string | null) => {
    const who = usageProvider(id, name);
    return "name" in who ? providerLabel(who.name) : translateInterface(who.text);
  };
  const kindLabel = useModelKindLabel();
  // Only tokens in the list: the column says so. Otherwise each amount names its unit.
  const mixed = rows.some(row => row.unit && row.unit !== "tokens");
  const amount = (row: StatsResponse["recent"][number]) => {
    if (row.unit && row.unit !== "tokens") return row.quantity == null && row.outcome !== "success" ? "–" : usageAmount(row.unit, row.quantity, format, translateInterface);
    if (kindOf(row) === "embedding" && mixed) return row.inputTokens == null ? "–" : translateInterface("{count} tokens", { count: row.inputTokens });
    const input = row.inputTokens == null ? "–" : format.number(row.inputTokens), output = row.outputTokens == null ? "–" : format.number(row.outputTokens);
    return mixed ? translateInterface("{input} / {output} tokens", { input, output }) : `${input} / ${output}`;
  };
  const time = (value: string) => new Date(value).toLocaleString(translateInterface.locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  if (!rows.length) return <p className="muted">{translateInterface("No traffic in this range.")}</p>;
  return <div className="table-wrap"><table className="data stack recent"><thead><tr>
    <th>{translateInterface("Model")}</th><th>{translateInterface("Outcome")}</th><th>{translateInterface("Time")}</th><th>{translateInterface("Source")}</th>
    <th className="r">{translateInterface(mixed ? "Amount" : "Tokens")}</th><th className="r">{translateInterface("Cost")}</th><th className="r">{translateInterface("Latency / TTFB")}</th><th className="r">{translateInterface("Throughput")}</th>
  </tr></thead><tbody>{rows.map((row) => {
    const outcome = outcomeWords(row.outcome);
    return <tr key={row.id}>
      <td className="lead"><span className="cell-main"><span className="mono">{row.modelId}</span><small>{providerWord(row.providerId, row.providerName)}{kindOf(row) !== "chat" && `, ${kindLabel(kindOf(row))}`}</small></span></td>
      <td data-label={translateInterface("Outcome")}><StateWord tone={outcome.tone} icon={outcome.icon}>{translateInterface(outcome.text)}{row.statusCode && row.outcome !== "success" ? ` (${row.statusCode})` : ""}</StateWord></td>
      <td data-label={translateInterface("Time")} className="nowrap">{time(row.createdAt)}</td>
      <td data-label={translateInterface("Source")}>{translateInterface(sourceWord(row.source))}</td>
      <td className="r" data-label={translateInterface(mixed ? "Amount" : "Tokens")}>{amount(row)}</td>
      <td className="r" data-label={translateInterface("Cost")}>{format.cost(row.costUsd)}</td>
      <td className="r nowrap" data-label={translateInterface("Latency / TTFB")}>{row.latencyMs == null ? "–" : format.number(row.latencyMs)} / {row.ttfbMs == null ? "–" : format.number(row.ttfbMs)} ms</td>
      <td className="r nowrap" data-label={translateInterface("Throughput")}>{kindOf(row) !== "chat" ? "–" : metric(row.tokensPerSecond, " t/s")}</td>
    </tr>;
  })}</tbody></table></div>;
}
