import type { ModelKind } from "./model-kind";

/** How much of its unit a request used: pictures, seconds of sound or video, characters, searches. Tokens have columns of their own. */

export const USAGE_UNITS = ["tokens", "pictures", "seconds", "characters", "searches"] as const;
export type UsageUnit = typeof USAGE_UNITS[number];

export const UNIT_OF: Record<ModelKind, UsageUnit> = {
  chat: "tokens", embedding: "tokens", decision: "tokens", image: "pictures", video: "seconds", speech: "seconds", tts: "characters", rerank: "searches",
};

const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
/** A number a provider gave, also as text. */
export function amount(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
  return Number.isFinite(number) && number >= 0 ? number : undefined;
}

/** Token counts of an answer; one that gives only their sum (embeddings, re-ranking) took them all in. */
export function answerTokens(answer: unknown): { input: number; output: number } {
  const usage = object(object(answer).usage);
  const count = (...fields: string[]) => fields.map(field => usage[field]).find(value => Number.isSafeInteger(value) && (value as number) >= 0) as number | undefined;
  const input = count("input_tokens", "prompt_tokens"), output = count("output_tokens", "completion_tokens");
  return { input: input ?? (output === undefined ? count("total_tokens") : undefined) ?? 0, output: output ?? 0 };
}

/** xAI counts what a request cost in these parts of a dollar. */
const TICKS = 10_000_000_000;
/** What the provider says the request cost, in dollars. Only OpenRouter's and xAI's numbers are known to be that. */
export const answerCost = (answer: unknown, vendor: string): number | undefined => {
  const usage = object(object(answer).usage);
  if (vendor === "openrouter") return amount(usage.cost);
  const ticks = vendor === "xai" ? amount(usage.cost_in_usd_ticks) : undefined;
  return ticks === undefined ? undefined : ticks / TICKS;
};

export const madePictures = (answer: unknown, asked: unknown): number => {
  const { data } = object(answer);
  return Array.isArray(data) ? data.length : amount(asked) || 1;
};
export const madeSeconds = (answer: unknown): number | undefined => amount(object(answer).seconds) ?? amount(object(answer).duration);
export const heardSeconds = (answer: unknown): number | undefined => amount(object(answer).duration) ?? amount(object(object(answer).usage).seconds);
export const searches = (answer: unknown): number =>
  amount(object(object(answer).usage).search_units) ?? amount(object(object(object(answer).meta).billed_units).search_units) ?? 1;
export const characters = (text: string): number => [...text].length;

/** How long a WAV recording is, from its header; other formats do not say it simply. */
export async function wavSeconds(file: Blob): Promise<number | undefined> {
  const view = new DataView(await file.slice(0, 64 * 1024).arrayBuffer());
  const tag = (at: number) => String.fromCharCode(...[0, 1, 2, 3].map(offset => view.getUint8(at + offset)));
  if (view.byteLength < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") return undefined;
  let rate = 0;
  for (let at = 12; at + 8 <= view.byteLength;) {
    const length = view.getUint32(at + 4, true);
    if (tag(at) === "fmt " && at + 20 <= view.byteLength) rate = view.getUint32(at + 16, true);
    // A recorder that streams does not know the length when it writes the header: it says none, or the most there is.
    if (tag(at) === "data") return rate ? Math.min(length || Infinity, file.size - at - 8) / rate : undefined;
    at += 8 + length + length % 2;
  }
  return undefined;
}
