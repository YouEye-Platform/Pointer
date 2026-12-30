import type { createPointerFormats } from "./i18n";
import type { ModelKind } from "./model-kind";

export type UsageUnit = "tokens" | "pictures" | "seconds" | "characters" | "searches";

export interface StatsResponse {
  days: number;
  sample: { requests: number; confidence: "low" | "medium" | "high" };
  totals: { requests: number; successful: number; errors: number; successRate: number | null; totalCost: number | null; knownCostSamples: number; inputTokens: number; outputTokens: number; cachedTokens: number };
  latency: { samples: number; p50: number | null; p95: number | null; p99: number | null; avg: number | null };
  ttfb: { samples: number; p50: number | null; p95: number | null };
  throughput: { samples: number; avg: number | null; p50: number | null };
  daily: Array<{ date: string; requests: number; successful: number; cost: number | null; inputTokens: number; outputTokens: number; successRate: number | null }>;
  recent: Array<{ id: string; modelId: string; providerId: string; providerName: string | null; instanceId: string | null; apiKeyId: string | null; source: string; outcome: string; statusCode: number | null; inputTokens: number | null; outputTokens: number | null; costUsd: number | null; latencyMs: number | null; ttfbMs: number | null; tokensPerSecond: number | null; createdAt: string; kind?: ModelKind; unit?: UsageUnit | null; quantity?: number | null }>;
  /** The same requests by type of model. */
  jobs?: Array<{ kind: ModelKind; requests: number; successful: number; unit: UsageUnit; quantity: number | null; unmeasured: number; inputTokens: number; outputTokens: number; totalCost: number | null; knownCostSamples: number }>;
}

export const metric = (value: number | null, suffix = "") => value == null ? "Unknown" : `${value.toFixed(value >= 100 ? 0 : 1)}${suffix}`;

/** An amount in its unit, in words; a minute and more in minutes. */
export function usageAmount(unit: Exclude<UsageUnit, "tokens">, quantity: number | null | undefined,
  format: ReturnType<typeof createPointerFormats>, translate: (text: string, values?: Record<string, string | number>) => string): string {
  if (quantity == null) return translate("Unknown");
  if (unit === "pictures") return translate("{count} pictures", { count: quantity });
  if (unit === "characters") return translate("{count} characters", { count: quantity });
  if (unit === "searches") return translate("{count} searches", { count: quantity });
  const minutes = quantity >= 59.95;
  return format.number(minutes ? quantity / 60 : quantity, { style: "unit", unit: minutes ? "minute" : "second", unitDisplay: "long", maximumFractionDigits: 1 });
}
