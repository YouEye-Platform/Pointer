import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { APP_PROVIDER_PREFIX } from "@pointer/contracts/provider-file";
import { db, schema } from "../db";
import { decrypt } from "./encryption";
import { pinnedFetch } from "./endpoint-fetch";
import { enginePool } from "./engine";
import { answerKeyState, parseJson, readAnswer } from "./relay-answer";
import { MODEL_KINDS, type ModelKind } from "./model-kind";
import { relays, servedKinds } from "./provider-vendor";

/**
 * The relay: Pointer's own requests to a provider, for everything but chat (embeddings, speech, images, re-ranking,
 * decisions and video). The engine keeps the connections and their keys; the relay reads them from where the engine
 * saves them, so it needs no engine process and never waits for one of the few engine places.
 */

/** A connection as the relay uses it. */
export type RelayConnection = {
  /** The engine's name of the connection. */
  name: string;
  owner: string;
  baseUrl: string;
  /** The keys that may be used, the active one first; none for a server without one. */
  keys: string[];
  headers: Record<string, string>;
  allowPrivateNetwork: boolean;
  /** A Market app's record, whose answers may point at the app's own address. */
  app: boolean;
  /** Video over this connection is the engine's (its own OpenAI-style route). */
  engineVideo: boolean;
};

/** Why a connection cannot take a request, as a sentence for the caller; the engine may still make videos over it. */
export type RelayRefusal = { status: 400 | 403 | 503; code: string; message: string; engineVideo?: boolean };
export const isRelayRefusal = (value: RelayConnection | RelayRefusal): value is RelayRefusal => "status" in value;

const unavailable = (message: string): RelayRefusal => ({ status: 403, code: "connection_unavailable", message });

type StoredSecret = { key?: string; headers?: Record<string, string> };
// Decryption derives a key each time (tens of milliseconds of one core): keep an app's secret while it is unchanged.
const secrets = new Map<string, { stored: string; value: StoredSecret }>();
function appSecret(id: string, stored: string | null): StoredSecret {
  if (!stored) { secrets.delete(id); return {}; }
  const known = secrets.get(id);
  if (known?.stored === stored) return known.value;
  const value = JSON.parse(decrypt(stored)) as StoredSecret;
  secrets.set(id, { stored, value });
  return value;
}

/** The app's own record: right even before this person's engine took a changed address or key. */
async function appConnection(owner: string, name: string): Promise<RelayConnection | RelayRefusal> {
  const [row] = await db.select({ provider: schema.managedAppProviders, paused: schema.managedAppProviderPeople.paused })
    .from(schema.managedAppProviders)
    .innerJoin(schema.managedAppProviderPeople, and(eq(schema.managedAppProviderPeople.providerId, schema.managedAppProviders.id),
      eq(schema.managedAppProviderPeople.userId, owner), eq(schema.managedAppProviderPeople.wanted, true)))
    .where(and(eq(schema.managedAppProviders.engineName, name), isNull(schema.managedAppProviders.deletedAt))).limit(1);
  if (!row) return unavailable("The selected connection is unavailable");
  if (row.paused) return unavailable("The selected connection is paused");
  if (row.provider.state !== "running") return { status: 503, code: "connection_stopped", message: `${row.provider.name} is not running` };
  return appRecordConnection(row.provider, owner);
}

/** An app's record as a connection, whether or not the app runs. */
export function appRecordConnection(provider: Pick<typeof schema.managedAppProviders.$inferSelect, "id" | "engineName" | "config" | "secret">, owner = ""): RelayConnection {
  const secret = appSecret(provider.id, provider.secret);
  return { name: provider.engineName, owner, baseUrl: (provider.config as { base_url: string }).base_url, keys: secret.key ? [secret.key] : [],
    headers: secret.headers ?? {}, allowPrivateNetwork: true, app: true, engineVideo: false };
}

/** The connection `name` of `owner`, ready for requests, or why it cannot take one. */
export async function relayConnection(owner: string, name: string): Promise<RelayConnection | RelayRefusal> {
  if (name.startsWith(APP_PROVIDER_PREFIX)) return appConnection(owner, name);
  const saved = (await enginePool.connections(owner)).get(name);
  if (!saved || saved.disabled) return unavailable("The selected connection is unavailable");
  if (saved.paused) return unavailable("The key of the selected connection is paused");
  if (!relays(saved))
    return { status: 400, code: "media_connection_unsupported", message: "This provider serves chat models only here", engineVideo: servedKinds(saved).includes("video") };
  if (saved.unreadableKey) return unavailable("The key of the selected connection cannot be read; enter it again");
  return { name, owner, baseUrl: saved.baseUrl, keys: saved.keys, headers: saved.headers, allowPrivateNetwork: saved.allowPrivateNetwork, app: false,
    engineVideo: saved.videoApi && saved.keys.length > 0 };
}

/** Which jobs each connection of `owner` can be used for. Of one the engine has not saved nothing is known, so nothing
 *  is ruled out. */
export async function ownerServedKinds(owner: string): Promise<(name: string) => readonly ModelKind[]> {
  const saved = await enginePool.connections(owner);
  return name => {
    const connection = name.startsWith(APP_PROVIDER_PREFIX) ? undefined : saved.get(name);
    return connection ? servedKinds(connection) : MODEL_KINDS;
  };
}

/** A route of the connection's API: its base address without a trailing route name, then `path`. */
export function relayUrl(baseUrl: string, path: string): string {
  const url = new URL(baseUrl);
  url.search = ""; url.hash = "";
  url.pathname = url.pathname.replace(/\/+$/, "").replace(/\/(?:chat\/completions|embeddings|responses)$/, "") + path;
  return url.toString();
}

// ── Keys ─────────────────────────────────────────────────────

/** A key the provider just refused is passed over for a while; only in memory, the engine's own file never changes. */
const coolingKeys = new Map<string, number>();
const REFUSED_KEY_MS = 10 * 60_000;
const BUSY_KEY_MS = 60_000;
const MAX_COOLING_MS = 60 * 60_000;
const MAX_COOLING_KEYS = 1000;
const keyIdentity = (connection: RelayConnection, key: string) =>
  createHash("sha256").update(JSON.stringify([connection.owner, connection.name, connection.baseUrl, key])).digest("hex");

/** `Retry-After` in milliseconds: seconds or a date. */
export function retryAfterMs(value: string | null, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const ms = /^\d{1,9}(?:\.\d+)?$/.test(value.trim()) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

/** The statuses after which another key may do: refused, out of credit, over its limit. */
const TRY_NEXT_KEY = new Set([401, 402, 429]);

/** Some providers answer 400 or 403 to a wrong key, and only the words tell: the answer is read here, and given back whole. */
async function readRefusal(response: Response): Promise<{ response: Response; keyRefused: boolean }> {
  if (response.status !== 400 && response.status !== 403) return { response, keyRefused: false };
  const bytes = await readAnswer(response, 1024 * 1024).catch(() => new Uint8Array());
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  return { response: new Response(bytes, { status: response.status, headers }), keyRefused: answerKeyState(response.status, parseJson(bytes)) === "refused" };
}

/** The keys to try in turn: those not cooling; when all are, the one that is free again first. */
function candidates(connection: RelayConnection, now = Date.now()): (string | undefined)[] {
  if (!connection.keys.length) return [undefined];
  const until = (key: string) => coolingKeys.get(keyIdentity(connection, key)) ?? 0;
  const free = connection.keys.filter(key => until(key) <= now);
  return free.length ? free : [[...connection.keys].sort((a, b) => until(a) - until(b))[0]];
}

function cool(connection: RelayConnection, key: string, response: Response, now = Date.now()) {
  const wait = response.status === 429 ? retryAfterMs(response.headers.get("retry-after"), now) ?? BUSY_KEY_MS : REFUSED_KEY_MS;
  if (coolingKeys.size >= MAX_COOLING_KEYS) for (const [id, until] of coolingKeys) if (until <= now) coolingKeys.delete(id);
  if (coolingKeys.size >= MAX_COOLING_KEYS) coolingKeys.delete(coolingKeys.keys().next().value!);
  coolingKeys.set(keyIdentity(connection, key), now + Math.min(wait, MAX_COOLING_MS));
}
/** Tests start from no memory of refused keys. */
export const forgetCoolingKeys = () => coolingKeys.clear();

// ── Requests ─────────────────────────────────────────────────

/** The connection's own headers never replace what the request itself is made of. */
const OWN_HEADERS = new Set(["host", "content-length", "transfer-encoding", "connection", "content-type", "accept-encoding"]);

export function relayHeaders(connection: Pick<RelayConnection, "headers">, key: string | undefined, contentType?: string, accept?: string, extra: Record<string, string> = {}): Headers {
  const headers = new Headers({ ...extra, "user-agent": "YouEye-AI", accept: accept ?? "*/*" });
  if (key) headers.set("authorization", `Bearer ${key}`);
  // As the engine does: a header the owner set on the connection wins over the key's.
  for (const [name, value] of Object.entries(connection.headers)) if (!OWN_HEADERS.has(name.toLowerCase())) headers.set(name, value);
  if (contentType) headers.set("content-type", contentType);
  return headers;
}

export type RelayRequest = {
  method?: "GET" | "POST" | "DELETE";
  body?: Uint8Array | string;
  contentType?: string;
  accept?: string;
  /** What this route of the provider asks for besides; the owner's own headers win. */
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** How long the provider may take to start answering. */
  headerTimeoutMs?: number;
};

/** A server on the owner's network may load a model before it answers. */
const HEADER_TIMEOUT_MS = 10 * 60_000;

/** The provider did not start answering in time. */
export class RelayTimeoutError extends Error {
  constructor() { super("The provider did not answer in time"); this.name = "RelayTimeoutError"; }
}

/** A file at an address that is not the connection's: asked without its key, and only from the internet. */
export async function publicFile(url: string, headers: Record<string, string> = {}, signal?: AbortSignal, headerTimeoutMs = 60_000): Promise<Response> {
  return startsWithin(headerTimeoutMs, signal, limited =>
    pinnedFetch(url, { method: "GET", headers: { ...headers, "user-agent": "YouEye-AI", accept: "*/*" }, signal: limited }, false));
}

/** An answer that has to start in time; how long it then goes on is up to who reads it. */
async function startsWithin(ms: number, signal: AbortSignal | undefined, ask: (signal: AbortSignal) => Promise<Response>): Promise<Response> {
  const deadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The address is looked up before there is a request to cut off, so the time is also kept here.
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => { const error = new RelayTimeoutError(); deadline.abort(error); reject(error); }, ms); });
  try {
    return await Promise.race([ask(signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal), late]);
  } finally { clearTimeout(timer); }
}

/**
 * Send one request to a connection. A key that is refused or over its limit gives way to the connection's next one;
 * the last answer is returned as it is. The body is sent once per key tried, so it is never a stream.
 */
export async function relayFetch(connection: RelayConnection, url: string, request: RelayRequest = {}): Promise<Response> {
  const keys = candidates(connection);
  for (const [index, key] of keys.entries()) {
    let response = await startsWithin(request.headerTimeoutMs ?? HEADER_TIMEOUT_MS, request.signal, signal => pinnedFetch(url, {
      method: request.method ?? "POST", body: request.body,
      headers: relayHeaders(connection, key, request.contentType, request.accept, request.headers), signal,
    }, connection.allowPrivateNetwork));
    if (key === undefined) return response;
    let keyRefused: boolean;
    ({ response, keyRefused } = await readRefusal(response));
    if (!keyRefused && !TRY_NEXT_KEY.has(response.status)) return response;
    cool(connection, key, response);
    if (index === keys.length - 1) return response;
    await response.body?.cancel().catch(() => {});
  }
  throw new Error("No key to try");
}
