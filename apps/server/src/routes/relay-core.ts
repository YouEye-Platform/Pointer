import type { Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { allowLongLivedStream } from "../http-runtime";
import { EndpointRefusedError } from "../services/endpoint-fetch";
import { ContinuationScope } from "../services/engine-continuation";
import { noteKeyState } from "../services/key-state";
import { kindRefusal, MODEL_KIND_ROUTES, type ModelKind } from "../services/model-kind";
import { isDefaultModel, resolveModel, type ModelEntry } from "../services/model-resolution";
import {
  isRelayRefusal, relayConnection, relayFetch, relayUrl, RelayTimeoutError, type RelayConnection, type RelayRequest,
} from "../services/relay";
import { answerKeyState, nextPart, parseJson, readAnswer, RelayAnswerTooLargeError, relayFailure, UnreadableAnswerError } from "../services/relay-answer";
import { connectionVendor } from "../services/provider-vendor";
import { answerCost, answerTokens } from "../services/usage-amount";
import { recordUsage, type UsageContext } from "../services/usage-telemetry";
import { authorizedTargets, type InferenceEnv } from "./inference";

/** What the relay's routes share: who may use which model, sending the request on, and answering the caller. */

export const MiB = 1024 * 1024;
/** What is read of an answer that is not streamed. */
const ANSWER_LIMIT = 128 * MiB;
const ERROR_LIMIT = MiB;
/** Answers after which a request is worth sending once more with a value the group chose instead of the caller's. */
const VALUE_REFUSED = [400, 404, 422, 500];

export type RelayContext = Context<InferenceEnv>;
type FailStatus = 400 | 402 | 403 | 404 | 413 | 415 | 422 | 429 | 499 | 502 | 503 | 504;

export const relayFail = (c: RelayContext, status: FailStatus, code: string, message: string) =>
  c.json({ error: { type: "invalid_request_error", code, message } }, status as 400);

export type RelayTarget = {
  connection: RelayConnection;
  /** The model as the provider names it. */
  model: string;
  /** The model as the caller named it, or its public name for one that was not named. */
  asked: string;
  kind: ModelKind;
  route: ModelEntry;
  scope: ContinuationScope;
  usage: UsageContext;
};

/** A model checked for this key, and the connection that serves it by the engine's name. */
export type ChosenModel = Omit<RelayTarget, "connection"> & { connectionName: string };

/** The model a request names, or the group's first for the job, checked for this key. */
export async function chosenModel(c: RelayContext, name: string | undefined, kind: ModelKind): Promise<ChosenModel | Response> {
  const apiKey = c.get("apiKey");
  const route = await resolveModel(name, apiKey, kind);
  if (!route && isDefaultModel(name)) return kind === "embedding"
    ? relayFail(c, 400, "model_required", "Name the embedding model: vectors of one model cannot be compared with another's, so there is no default. GET /v1/models lists it")
    : relayFail(c, 404, "model_not_found", `This group has no model for ${MODEL_KIND_ROUTES[kind]}`);
  if (!route?.providerAccountId) return relayFail(c, 404, "model_not_found", "This instance has no connected route for that model");
  const asked = isDefaultModel(name) ? route.requestName : name!;
  const refusal = kindRefusal(asked, route.kinds, kind, route.modelKinds);
  if (refusal) return relayFail(c, 400, "model_kind_mismatch", refusal);
  // Routing rules serve chat models only (the group editor refuses others).
  if (route.combo) return relayFail(c, 400, "model_kind_mismatch", `${asked} is a routing rule; name one model`);
  const authorized = await authorizedTargets(route, apiKey);
  if (authorized === "connection_unavailable") return relayFail(c, 403, "connection_unavailable", "The selected connection is unavailable");
  const target = authorized[0];
  if (!target) return relayFail(c, 404, "model_unavailable", "No authorized connected route can serve this model");
  const scope = relayScope(c);
  if (scope instanceof Response) return scope;
  return {
    connectionName: target.account.engineProvider!, model: target.model, asked, kind, route, scope,
    usage: { requestId: c.get("gatewayRequestId") ?? crypto.randomUUID(), apiKeyId: apiKey.id, userId: apiKey.userId, instanceId: apiKey.instanceId,
      modelId: route.modelId, catalogEntityId: route.catalogEntityId, providerId: route.providerId, providerAccountId: target.account.id,
      source: apiKey.usageSource ?? "proxy", kind },
  };
}

/** What signs the names this app is given. */
export function relayScope(c: RelayContext): ContinuationScope | Response {
  const secret = process.env.ENCRYPTION_SECRET;
  const { userId, instanceId } = c.get("apiKey");
  return secret ? new ContinuationScope(secret, userId, instanceId) : relayFail(c, 503, "configuration_unavailable", "Inference configuration is unavailable");
}

/** The model for a request, with the connection that serves it ready for the relay. */
export async function relayTarget(c: RelayContext, name: string | undefined, kind: ModelKind): Promise<RelayTarget | Response> {
  const chosen = await chosenModel(c, name, kind);
  if (chosen instanceof Response) return chosen;
  const { connectionName, ...target } = chosen;
  const connection = await relayConnection(c.get("apiKey").userId, connectionName);
  return isRelayRefusal(connection) ? relayFail(c, connection.status, connection.code, connection.message) : { ...target, connection };
}

/** Remember what an answer said about the connection's key. */
export function noteRelayKey(connection: RelayConnection, status: number, body?: unknown) {
  if (!connection.keys.length) return;
  noteKeyState(connection.owner, connection.name, answerKeyState(status, body));
}

/** Provider response headers a caller may see. */
function answerHeaders(response: Response): Headers {
  const headers = new Headers();
  for (const name of ["content-type", "content-length", "retry-after", "content-disposition"])
    if (response.headers.has(name)) headers.set(name, response.headers.get(name)!);
  // A compressed answer is never asked for (services/relay.ts), so its length is right as it is.
  return headers;
}

type StreamEnd = "success" | "client_abort" | "incomplete_stream";
/** How long a stream may be silent: a slow computer needs minutes for its next part, a dead connection never sends one. */
const STREAM_IDLE_MS = 10 * 60_000;

/** Hand a body on as it comes, and say once how it ended: a caller that leaves also ends the read under way. */
export function passThrough(body: ReadableStream<Uint8Array>, signal: AbortSignal, ended: (outcome: StreamEnd) => void, idleMs = STREAM_IDLE_MS) {
  const reader = body.getReader();
  let over = false;
  const end = (outcome: StreamEnd) => { if (!over) { over = true; ended(signal.aborted ? "client_abort" : outcome); } };
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await nextPart(reader, idleMs);
        if (next.done) { end("success"); controller.close(); } else controller.enqueue(next.value);
      } catch (error) { end("incomplete_stream"); controller.error(error); await reader.cancel().catch(() => {}); }
    },
    async cancel(reason) { end("client_abort"); await reader.cancel(reason).catch(() => {}); },
  });
}

/**
 * Send a request for `target` and answer the caller. JSON is read whole (for its token counts), sound and event
 * streams go through as they come. `project` may change a JSON answer; `instead` is sent once when the provider refuses
 * the first request's values, or answers one of `on`: to another `path`, and with `root` one beside the provider's /v1.
 * `unserved` answers in place of a provider that has no such route. `quantity` says how much of its unit an answer is
 * (an answer that is no JSON is not given); `usageId` names the record.
 */
export async function relayAnswer(c: RelayContext, target: RelayTarget, path: string, request: RelayRequest,
  options: { project?: (value: unknown) => unknown; instead?: RelayRequest & { path?: string; root?: boolean; on?: readonly number[] };
    unserved?: () => Promise<Response>; quantity?: (answer?: unknown) => number | undefined; usageId?: string } = {}): Promise<Response> {
  // A server on the owner's network may take minutes to load a model.
  allowLongLivedStream(c.env, c.req.raw, true);
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const record = (status: number, outcome: "success" | "upstream_error" | "client_abort" | "incomplete_stream" | "timeout", ttfb: number | null, body?: unknown, mayHaveCost = false) => {
    const tokens = answerTokens(body);
    recordUsage(target.usage, tokens.input, tokens.output, status, elapsed(), ttfb, target.usage.source, { outcome, mayHaveCost,
      ...(outcome === "success" ? { quantity: options.quantity?.(body), providerCost: answerCost(body, connectionVendor(target.connection)) } : {}) }, options.usageId);
  };
  try {
    const send = (url: string, body: RelayRequest) => relayFetch(target.connection, url, { ...body, signal: c.req.raw.signal });
    const url = relayUrl(target.connection.baseUrl, path);
    let response = await send(url, request);
    const { instead } = options;
    if (instead && (instead.on ?? VALUE_REFUSED).includes(response.status)) {
      const other = relayUrl(instead.root ? target.connection.baseUrl.replace(/\/v1\/*$/, "") : target.connection.baseUrl, instead.path ?? path);
      if (!instead.path || other !== url) { await response.body?.cancel().catch(() => {}); response = await send(other, instead); }
    }
    if (options.unserved && (response.status === 404 || response.status === 405)) {
      await response.body?.cancel().catch(() => {});
      return await options.unserved();
    }
    const ttfb = elapsed();
    if (!response.ok) {
      const bytes = await readAnswer(response, ERROR_LIMIT).catch(() => new Uint8Array());
      const said = parseJson(bytes);
      const failure = relayFailure(response.status, said, target.asked, target.kind);
      noteRelayKey(target.connection, response.status, said);
      record(response.status, "upstream_error", ttfb);
      const answer = relayFail(c, failure.status, failure.code, failure.message);
      const retry = response.headers.get("retry-after");
      if (retry && /^[\x20-\x7e]{1,64}$/.test(retry)) answer.headers.set("retry-after", retry);
      return answer;
    }
    noteRelayKey(target.connection, response.status);
    const type = response.headers.get("content-type") ?? "";
    if (response.body && !/^application\/(?:[\w.-]+\+)?json\b/i.test(type)) {
      return new Response(passThrough(response.body, c.req.raw.signal, outcome =>
        record(outcome === "client_abort" ? 499 : outcome === "success" ? response.status : 502, outcome, ttfb)),
      { status: response.status, headers: answerHeaders(response) });
    }
    const bytes = await readAnswer(response, ANSWER_LIMIT);
    const json = parseJson(bytes);
    if (json === undefined) { record(502, "upstream_error", ttfb, undefined, true); return relayFail(c, 502, "provider_error", "The provider's answer could not be read"); }
    if (options.project) {
      const projected = await options.project(json);
      record(response.status, "success", ttfb, json);
      return c.json(projected as object, 200);
    }
    record(response.status, "success", ttfb, json);
    const headers = answerHeaders(response);
    headers.delete("content-length");
    return new Response(bytes, { status: response.status, headers });
  } catch (error) {
    if (c.req.raw.signal.aborted) { record(499, "client_abort", null); return relayFail(c, 499, "client_closed_request", "The request was cancelled"); }
    if (error instanceof RelayTimeoutError) { record(504, "timeout", null); return relayFail(c, 504, "provider_timeout", "The provider did not answer in time"); }
    // Only a request that never left is known to have cost nothing.
    record(502, "upstream_error", null, undefined, !(error instanceof EndpointRefusedError));
    if (error instanceof EndpointRefusedError)
      return relayFail(c, 502, "provider_address_refused", "The provider's address is not one this connection may reach");
    if (error instanceof RelayAnswerTooLargeError || error instanceof UnreadableAnswerError) return relayFail(c, 502, "provider_error", error.message);
    return relayFail(c, 502, "inference_unavailable", "The provider could not be reached");
  }
}

export type JsonBody = Record<string, unknown> & { model?: string };

/** A JSON body; its model may be left out for the group's first one. */
export async function readJsonBody(c: RelayContext): Promise<JsonBody | Response> {
  let body: unknown;
  try { body = await c.req.json(); } catch { /* answered below */ }
  if (!body || typeof body !== "object" || Array.isArray(body)) return relayFail(c, 400, "invalid_request", "A JSON object is required");
  const model = (body as { model?: unknown }).model;
  if (model !== undefined && model !== null && typeof model !== "string") return relayFail(c, 400, "invalid_request", "The model must be a name");
  return { ...body, model: model ?? undefined };
}

/** A JSON body for the provider: its own model name, and what the caller names people by scoped to this instance as on chat routes. */
export function relayJson(target: RelayTarget, body: Record<string, unknown>): RelayRequest {
  const sent: Record<string, unknown> = { ...body, model: target.model };
  for (const name of ["user", "safety_identifier", "prompt_cache_key"]) if (typeof body[name] === "string") sent[name] = target.scope.cacheKey(body[name]);
  return { body: new TextEncoder().encode(JSON.stringify(sent)), contentType: "application/json" };
}

/** A multipart body for the provider, rebuilt with a boundary of its own. */
export async function relayForm(target: RelayTarget, form: FormData): Promise<RelayRequest> {
  const sent = new FormData();
  for (const [name, value] of form.entries())
    if (name !== "model") sent.append(name, name === "user" && typeof value === "string" ? target.scope.cacheKey(value) : value);
  sent.set("model", target.model);
  const encoded = new Response(sent);
  return { contentType: encoded.headers.get("content-type")!, body: new Uint8Array(await encoded.arrayBuffer()) };
}

/** Refuse a body over `maxSize` in the shape the relay's routes use. */
export const relayLimit = (maxSize: number) => bodyLimit({ maxSize,
  onError: c => relayFail(c as RelayContext, 413, "request_too_large", `The request body is larger than ${maxSize / MiB} MiB`) });
