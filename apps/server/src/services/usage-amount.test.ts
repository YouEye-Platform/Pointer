import { expect, test } from "bun:test";
import { answerCost, answerTokens, characters, heardSeconds, madePictures, madeSeconds, searches, wavSeconds } from "./usage-amount";
import { buildUsageValues } from "./usage-telemetry";
import { safeUsageDiagnostic } from "./engine-receipt-spool";

const wav = (seconds: number, options: { length?: number; extra?: boolean } = {}) => {
  const rate = 16_000, extra = options.extra ? 10 : 0, bytes = new Uint8Array(44 + extra + rate * seconds), view = new DataView(bytes.buffer);
  const tag = (at: number, text: string) => bytes.set(new TextEncoder().encode(text), at);
  tag(0, "RIFF"); tag(8, "WAVE"); tag(12, "fmt "); view.setUint32(16, 16, true); view.setUint32(28, rate, true);
  // A chunk of odd length is followed by one empty byte.
  if (extra) { tag(36, "LIST"); view.setUint32(40, 1, true); }
  tag(36 + extra, "data"); view.setUint32(40 + extra, options.length ?? rate * seconds, true);
  return new Blob([bytes]);
};

test("token counts come in several names, and a sum alone is what went in", () => {
  expect(answerTokens({ usage: { prompt_tokens: 6, total_tokens: 6 } })).toEqual({ input: 6, output: 0 });
  expect(answerTokens({ usage: { total_tokens: 9 } })).toEqual({ input: 9, output: 0 });
  expect(answerTokens({ usage: { input_tokens: 7, output_tokens: 11, total_tokens: 18 } })).toEqual({ input: 7, output: 11 });
  expect(answerTokens({ usage: { output_tokens: 4, total_tokens: 9 } })).toEqual({ input: 0, output: 4 });
  for (const answer of [undefined, "text", { usage: { prompt_tokens: "6" } }, { usage: null }]) expect(answerTokens(answer)).toEqual({ input: 0, output: 0 });
});

test("an answer says how much of its unit it is", () => {
  expect(madePictures({ data: [{}, {}] }, 1)).toBe(2);
  expect([madePictures(undefined, 3), madePictures(undefined, undefined), madePictures(undefined, "2")]).toEqual([3, 1, 2]);
  expect([madeSeconds({ seconds: "8" }), madeSeconds({ duration: 5 }), madeSeconds({ seconds: "auto" })]).toEqual([8, 5, undefined]);
  expect([heardSeconds({ duration: 2.5 }), heardSeconds({ usage: { type: "duration", seconds: 9 } }), heardSeconds({ text: "hello" })]).toEqual([2.5, 9, undefined]);
  expect([searches({ usage: { search_units: 2 } }), searches({ meta: { billed_units: { search_units: 3 } } }), searches({ results: [] })]).toEqual([2, 3, 1]);
  expect(characters("Grüße 👋")).toBe(7);
});

test("a WAV recording says its own length, also when its recorder did not know it yet", async () => {
  expect(await wavSeconds(wav(3))).toBe(3);
  expect(await wavSeconds(wav(2, { extra: true }))).toBe(2);
  for (const length of [0xffffffff, 0]) expect(await wavSeconds(wav(4, { length }))).toBe(4);
  for (const other of [new Blob([new Uint8Array(8)]), new Blob(["ID3 and more than twelve bytes"]), new Blob([])]) expect(await wavSeconds(other)).toBeUndefined();
});

test("a cost is taken only from a provider whose number is known to be one", () => {
  const answer = { usage: { cost: 0.04 } };
  expect([answerCost(answer, "openrouter"), answerCost(answer, "server"), answerCost({ usage: { cost: -1 } }, "openrouter"), answerCost({}, "openrouter")]).toEqual([0.04, undefined, undefined, undefined]);
  // xAI counts ten thousand millionths of a dollar.
  const ticks = { usage: { cost_in_usd_ticks: 500_000_000 } };
  expect([answerCost(ticks, "xai"), answerCost(ticks, "openrouter"), answerCost(answer, "xai")]).toEqual([0.05, undefined, undefined]);
});

test("a cost is known from the provider's word or counted tokens, and otherwise unknown, never nothing", () => {
  const ctx = { userId: "person", instanceId: "app", modelId: "studio/brush", providerId: "studio", kind: "image" as const };
  const priced = { inputPrice: 2, outputPrice: 8, source: "provider_models" };
  const values = (input: number, output: number, status: number, metrics: Parameters<typeof buildUsageValues>[9]) => {
    const { costUsd, costStatus, priceSource, kind, unit, quantity } = buildUsageValues(ctx, priced, "openai-compatible", input, output, status, 5, null, "proxy", metrics);
    return { costUsd, costStatus, priceSource, kind, unit, quantity };
  };
  expect(values(0, 0, 200, { outcome: "success", quantity: 2 })).toEqual({ costUsd: null, costStatus: "unknown", priceSource: "provider_models", kind: "image", unit: "pictures", quantity: "2" });
  expect(values(3, 9, 200, { outcome: "success", quantity: 1, providerCost: 0.04 })).toMatchObject({ costUsd: "0.04", costStatus: "known", priceSource: "provider" });
  expect(values(1_000_000, 0, 200, { outcome: "success" })).toMatchObject({ costUsd: "2", costStatus: "known", quantity: null });
  expect(values(0, 0, 401, { outcome: "upstream_error" })).toMatchObject({ costUsd: "0", costStatus: "known" });
  // A failure that is not the provider's own refusal may have been paid for.
  expect(values(0, 0, 502, { outcome: "upstream_error", mayHaveCost: true })).toMatchObject({ costUsd: null, costStatus: "unknown" });
  for (const [status, outcome] of [[499, "client_abort"], [504, "timeout"], [502, "incomplete_stream"]] as const)
    expect(values(0, 0, status, { outcome })).toMatchObject({ costUsd: null, costStatus: "unknown" });
  const { kind, unit } = buildUsageValues({ ...ctx, kind: undefined }, priced, "openai-compatible", 1, 1, 200, 5);
  expect([kind, unit]).toEqual(["chat", "tokens"]);
});

test("the spool keeps the type and the amount, and nothing it does not know", () => {
  expect(safeUsageDiagnostic({ kind: "image", unit: "pictures", quantity: "2", priceSource: "provider" })).toMatchObject({ kind: "image", unit: "pictures", quantity: "2", priceSource: "provider" });
  const odd = safeUsageDiagnostic({ kind: "a secret", unit: "secrets", quantity: "many" });
  for (const field of ["kind", "unit", "quantity"]) expect(odd).not.toHaveProperty(field);
});
