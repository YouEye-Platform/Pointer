import type { Vendor } from "./provider-vendor";
import { UnreadableAnswerError } from "./relay-answer";

/** Re-ranking in the form Jina and Cohere made usual: a query and documents in, their places and scores out. */

export class RerankRequestError extends Error {}

type Fields = Record<string, unknown>;
const record = (value: unknown): Fields | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Fields : undefined;

export function rerankRequest(body: Fields, vendor: Vendor): Fields {
  if (typeof body.query !== "string" || !body.query.trim()) throw new RerankRequestError("A query is required");
  if (!Array.isArray(body.documents) || !body.documents.length) throw new RerankRequestError("Documents are required: a list of texts");
  const top = body.top_n;
  if (top !== undefined && top !== null && (!Number.isSafeInteger(top) || (top as number) < 1)) throw new RerankRequestError("top_n must be a whole number of at least 1");
  const documents = body.documents.map(document => {
    if (typeof document === "string") return document;
    const { text, image } = record(document) ?? {};
    if (typeof text !== "string" && typeof image !== "string") throw new RerankRequestError("Every document must be a text, or an object with a text");
    // Servers read texts only; a document that is just its text can be one.
    return typeof text === "string" && image === undefined && vendor === "server" ? text : document;
  });
  const { top_n: _top, ...rest } = body;
  return { ...rest, documents, ...(top ? { top_n: top } : {}) };
}

/** The provider's answer with the usual names, best first and no longer than asked for. */
export function rerankAnswer(answer: unknown, request: Fields): unknown {
  const body = record(answer);
  const given = Array.isArray(answer) ? answer : [body?.results, body?.data].find(Array.isArray);
  if (!given) throw new UnreadableAnswerError();
  const amount = (request.documents as unknown[]).length;
  const results = given.map(entry => {
    const { score, relevance_score: relevance = score, ...rest } = record(entry) ?? {};
    if (!Number.isSafeInteger(rest.index) || (rest.index as number) < 0 || (rest.index as number) >= amount || typeof relevance !== "number") throw new UnreadableAnswerError();
    return { ...rest, index: rest.index as number, relevance_score: relevance };
  }).sort((one, other) => other.relevance_score - one.relevance_score);
  const { results: _results, data: _data, ...rest } = body ?? {};
  return { ...rest, results: typeof request.top_n === "number" ? results.slice(0, request.top_n) : results };
}
