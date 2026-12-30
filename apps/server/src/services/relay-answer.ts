import { keyStateOf } from "./key-answer";
import { MODEL_KIND_ROUTES, type ModelKind } from "./model-kind";

/**
 * What a provider's answer to a relayed request becomes for the caller: its status, its body and what it says about
 * use. A provider's refusal of the connection's key is not the caller's: a 401 would tell an app its own key is wrong.
 */

export class RelayAnswerTooLargeError extends Error {
  constructor() { super("The provider's answer is too large"); this.name = "RelayAnswerTooLargeError"; }
}

/** An answer that is not what its route promises. */
export class UnreadableAnswerError extends Error {
  constructor(message = "The provider's answer could not be read") { super(message); this.name = "UnreadableAnswerError"; }
}

/** The next part of a body, or an error when it does not come within `idleMs`. */
export async function nextPart(reader: ReadableStreamDefaultReader<Uint8Array>, idleMs: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([reader.read(), new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("The provider stopped answering")), idleMs);
    })]);
  } finally { clearTimeout(timer); }
}

/** Read a whole answer, at most `maximum` bytes and never waiting longer than `idleMs` for its next part. */
export async function readAnswer(response: Response, maximum: number, idleMs = 5 * 60_000): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.body) return new Uint8Array();
  const stated = Number(response.headers.get("content-length"));
  if (stated > maximum) { await response.body.cancel().catch(() => {}); throw new RelayAnswerTooLargeError(); }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const next = await nextPart(reader, idleMs);
      if (next.done) break;
      size += next.value.byteLength;
      if (size > maximum) throw new RelayAnswerTooLargeError();
      chunks.push(next.value);
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

export function parseJson(bytes: Uint8Array): unknown {
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { return undefined; }
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

/** The provider's own words in an error answer, one line of at most 500 characters. */
export function providerMessage(value: unknown): string | undefined {
  const body = record(value);
  const error = record(body?.error);
  // A server's own check of a request says it in a list: [{loc, msg}].
  const detail = Array.isArray(body?.detail) ? record(body.detail[0]) : record(body?.detail);
  const place = Array.isArray(detail?.loc) ? detail.loc.filter(part => part !== "body").join(".") : "";
  const checked = typeof detail?.msg === "string" ? `${place ? `${place}: ` : ""}${detail.msg}` : detail?.message;
  const text = [error?.message, body?.error, body?.message, body?.detail, checked].find(entry => typeof entry === "string" && entry.trim());
  return typeof text === "string" ? text.replace(/\s+/g, " ").trim().slice(0, 500) : undefined;
}

/** What an answer says about the connection's key; some answer 400 or 403 to a wrong one. */
export function answerKeyState(status: number, body: unknown) {
  const code = record(record(body)?.error)?.code;
  return keyStateOf(status, { code: typeof code === "string" ? code : null, message: providerMessage(body) });
}

export type RelayFailure = { status: 400 | 402 | 404 | 413 | 415 | 422 | 429 | 502 | 503 | 504; code: string; message: string };

/** A provider's error status as the caller gets it. */
export function relayFailure(status: number, body: unknown, model: string, kind: ModelKind): RelayFailure {
  const said = providerMessage(body);
  const because = said ? `: ${said}` : "";
  switch (answerKeyState(status, body) === "refused" ? 401 : status) {
    // The provider's message about a key can quote part of it: only the fact goes on.
    case 401: return { status: 502, code: "provider_key_refused", message: "The provider refused the key of this connection" };
    case 402: return { status: 402, code: "provider_out_of_credit", message: "The provider account of this connection is out of credit" };
    case 403: return { status: 502, code: "provider_refused", message: `The provider refused the request${because}` };
    case 404: case 405: return { status: 404, code: "provider_route_missing",
      message: said ? `The provider could not find it: ${said}` : `The provider of ${model} does not answer ${MODEL_KIND_ROUTES[kind]}` };
    case 400: case 413: case 415: case 422: return { status: status as 400, code: "provider_rejected_request", message: said ?? "The provider did not accept the request" };
    case 429: return { status: 429, code: "provider_rate_limited", message: `The provider is limiting requests${because}` };
    case 503: case 529: return { status: 503, code: "provider_busy", message: `The provider is busy${because}` };
    case 504: return { status: 504, code: "provider_timeout", message: "The provider did not answer in time" };
    default: return { status: 502, code: "provider_error", message: `The provider answered with an error${because}` };
  }
}
