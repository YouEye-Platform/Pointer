import type { EngineProcess } from "@pointer/engine";
import {
  CUSTOM_PRESET, KNOWN_UNLISTED_PROVIDERS, connectionUsable, customEndpoint, offered, signInConnection, type ConnectionAccount, offeredEndpoint,
} from "@pointer/contracts/offered-providers";

/**
 * Which of the engine's providers Pointer offers, applied to what the engine answers and to what an owner's
 * engine already holds. The list itself is `@pointer/contracts/offered-providers`.
 */

export type EngineProvider = {
  name: string; adapter?: string; baseUrl?: string; disabled?: boolean;
  hasApiKey?: boolean; hasHeaders?: boolean; authMode?: string;
};
export type EnginePreset = {
  id: string; label?: string; auth?: string; keyOptional?: boolean; oauthProvider?: string;
  provider?: Record<string, unknown>; [field: string]: unknown;
};
/** What the engine offers: its presets, its sign-ins, its key providers, and every provider id among them. */
export type EngineOffer = { presets: EnginePreset[]; signIns: string[]; known: Set<string> };

/** The built-in ChatGPT connection. Pointer never offers it; it stays, because the engine needs a default provider. */
export const CHATGPT_CONNECTION = "openai";
/** The OpenAI API key connection, which takes image and transcription jobs once ChatGPT is off. */
export const OPENAI_KEY_CONNECTION = "openai-apikey";

async function engineJson(engine: EngineProcess, path: string): Promise<unknown> {
  const response = await engine.management(path);
  if (!response.ok) { await response.body?.cancel(); throw new Error(`Engine ${path.split("?")[0]} failed`); }
  return response.json();
}

async function engineCall(engine: EngineProcess, path: string, method: string, body?: object): Promise<boolean> {
  const response = await engine.management(path, { method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  await response.body?.cancel();
  return response.ok;
}

const records = (value: unknown, field?: string): Record<string, unknown>[] => {
  const list = field ? (value as Record<string, unknown> | null)?.[field] : value;
  return Array.isArray(list) ? list.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object") : [];
};

// The engine's presets and sign-ins are fixed for an engine release, so one read serves the process.
let cachedOffer: Promise<EngineOffer> | undefined;

/** The engine's presets, sign-ins and key providers (read once per process). */
export function engineOffer(engine: EngineProcess): Promise<EngineOffer> {
  cachedOffer ??= (async () => {
    const [presets, signIns, keyProviders] = await Promise.all([
      engineJson(engine, "/api/provider-presets"), engineJson(engine, "/api/oauth/providers"), engineJson(engine, "/api/key-providers"),
    ]);
    const presetRows = records(presets, "providers").filter(row => typeof row.id === "string") as EnginePreset[];
    const signInIds = (Array.isArray((signIns as { providers?: unknown })?.providers) ? (signIns as { providers: unknown[] }).providers : [])
      .filter((id): id is string => typeof id === "string");
    const keyIds = records(keyProviders, "providers").map(row => row.id).filter((id): id is string => typeof id === "string");
    const known = new Set([...presetRows.flatMap(row => [row.id, ...(row.oauthProvider ? [row.oauthProvider] : [])]), ...signInIds, ...keyIds,
      ...KNOWN_UNLISTED_PROVIDERS]);
    known.delete(CUSTOM_PRESET);
    return { presets: presetRows, signIns: signInIds, known };
  })().catch(error => { cachedOffer = undefined; throw error; });
  return cachedOffer;
}

/** The preset of an engine provider name, if it has one. */
export function presetOf(offer: Pick<EngineOffer, "presets">, name: string): EnginePreset | undefined {
  return offer.presets.find(row => row.id === name) ?? offer.presets.find(row => row.oauthProvider === name);
}

/** The preset of `name` as Pointer offers it (xAI as a key provider), or undefined when Pointer does not offer it. */
function offeredPresetOf(offer: Pick<EngineOffer, "presets">, name: string): EnginePreset | undefined {
  const preset = presetOf(offer, name);
  return preset ? offeredPresets([preset])[0] : undefined;
}

/** Whether Pointer offers an engine provider row the way it is connected, or it is a Custom endpoint. */
export function offeredRow(row: Pick<EngineProvider, "name" | "authMode" | "baseUrl">, offer: EngineOffer): boolean {
  if (customEndpoint(row.name, offer.known)) return true;
  return offered(row.name, signInConnection({ authMode: row.authMode, preset: offeredPresetOf(offer, row.name) }) ? "sign-in" : "key")
    && offeredEndpoint(row.name, row.baseUrl);
}

/**
 * The presets Pointer shows: offered ones and Custom. A provider the engine connects by sign-in but Pointer
 * offers only with an API key (xAI) is shown as a key provider.
 */
export function offeredPresets(presets: readonly EnginePreset[]): EnginePreset[] {
  return presets.flatMap(preset => {
    if (preset.id === CUSTOM_PRESET) return [preset];
    const signIn = signInConnection({ preset });
    if (signIn && offered(preset.oauthProvider ?? preset.id, "sign-in")) return [preset];
    if (!offered(preset.id, "key")) return [];
    if (!signIn) return [offeredAddresses(preset)];
    const { oauthProvider: _signIn, ...rest } = preset;
    return [{ ...rest, auth: "key", provider: { ...preset.provider, authMode: "key" } }];
  });
}

/**
 * A preset without the addresses Pointer does not offer (a plan's, see NOT_OFFERED_ENDPOINTS): its choices lose them,
 * and a default at one of them becomes the first offered choice. The engine's note, which names the plan, goes too.
 */
function offeredAddresses(preset: EnginePreset): EnginePreset {
  const choices = Array.isArray(preset.baseUrlChoices) ? preset.baseUrlChoices as { id?: string; baseUrl?: string }[] : undefined;
  if (!choices?.some(choice => !offeredEndpoint(preset.id, choice.baseUrl))
    && offeredEndpoint(preset.id, typeof preset.baseUrl === "string" ? preset.baseUrl : undefined)) return preset;
  const kept = (choices ?? []).filter(choice => offeredEndpoint(preset.id, choice.baseUrl));
  const { note: _plan, ...rest } = preset;
  const baseUrl = typeof preset.baseUrl === "string" && offeredEndpoint(preset.id, preset.baseUrl)
    ? preset.baseUrl : kept.find(choice => choice.baseUrl)?.baseUrl ?? "";
  return { ...rest, baseUrl, baseUrlChoices: kept };
}

/** The sign-ins Pointer offers, from the engine's list. */
export const offeredSignIns = (ids: readonly string[]) => ids.filter(id => offered(id, "sign-in"));

const NOT_OFFERED = "Pointer does not offer this provider. Connect one with an API key, a model server on your network or a custom endpoint.";
const NOT_OFFERED_ADDRESS = "Pointer does not offer this provider's plan at this address. Use its pay-as-you-go address with an API key.";
const NOT_OFFERED_API = "Pointer does not offer this API for a connection. Use OpenAI Chat Completions, OpenAI Responses or Anthropic Messages.";

/**
 * The APIs a new or changed connection may speak: the three a Custom endpoint offers, and an offered provider's own
 * (Gemini's, Azure OpenAI's, Ollama Cloud's). The engine's other adapters drive subscriptions and agent programs
 * (Cursor, Kiro, Claude Code, Mistral Vibe and the like), which Pointer does not offer, so a connection can't reach one
 * by naming its adapter.
 */
const ENDPOINT_ADAPTERS = new Set(["openai-chat", "openai-responses", "anthropic"]);
const presetAdapters = (preset: EnginePreset) => [preset.adapter, preset.provider?.adapter].filter(value => typeof value === "string");
function adapterOffered(adapter: string | undefined, preset: EnginePreset | undefined): boolean {
  if (adapter === undefined || ENDPOINT_ADAPTERS.has(adapter)) return true;
  return preset !== undefined && presetAdapters(preset).includes(adapter);
}

/**
 * Whether a stored connection speaks an API Pointer offers. A provider on the list: as for a change (above). A Custom
 * endpoint: any API an offered provider speaks, so an endpoint saved through the API with Gemini's or Azure OpenAI's
 * stays; one that drives a subscription or agent program does not.
 */
function storedAdapterOffered(row: Pick<EngineProvider, "name" | "adapter">, offer: EngineOffer): boolean {
  if (!customEndpoint(row.name, offer.known)) return adapterOffered(row.adapter, offeredPresetOf(offer, row.name));
  return row.adapter === undefined || ENDPOINT_ADAPTERS.has(row.adapter)
    || offeredPresets(offer.presets).some(preset => presetAdapters(preset).includes(row.adapter!));
}

/** Requests that end or remove something, never refused: signing out, cancelling a sign-in. */
const ENDING_OPERATIONS = new Set(["/api/oauth/logout", "/api/oauth/login/cancel"]);

/**
 * Why Pointer refuses a management request, or undefined to let it through. Starting a sign-in, adding a key or
 * adding or changing a provider is refused for a provider Pointer does not offer; reading, deleting and signing out
 * are not, except deleting the engine's built-in ChatGPT row, which the OpenAI API key needs (see alignMediaDefault).
 * Names are read the way the engine reads them: trimmed, and a sign-in provider in lower case.
 */
export function connectionRefusal(method: string, operation: string, query: URLSearchParams, body: Record<string, unknown> | undefined,
  offer: EngineOffer): string | undefined {
  const text = (value: unknown) => typeof value === "string" ? value.trim() : undefined;
  if (method === "DELETE" && operation === "/api/providers" && text(query.get("name")) === CHATGPT_CONNECTION) return NOT_OFFERED;
  if (method === "GET" || method === "HEAD" || method === "DELETE" || ENDING_OPERATIONS.has(operation)) return undefined;
  if (operation === "/api/oauth/login" || operation === "/api/oauth/login/code") {
    const provider = text(body?.provider)?.toLowerCase();
    return provider && offered(provider, "sign-in") ? undefined : NOT_OFFERED;
  }
  if (operation === "/api/providers" && method === "POST") {
    const name = text(body?.name);
    if (!name) return undefined;
    const provider = body?.provider && typeof body.provider === "object" ? body.provider as Record<string, unknown> : {};
    // A name the engine knows is never a new Custom endpoint, even one it learned after the offered list began: the
    // engine fills a row of that name from its own entry (address, models, headers). An owner's endpoint saved under
    // such a name before stays theirs (customEndpoint), and can be changed, but not added again.
    const custom = customEndpoint(name, offer.known) && !offer.known.has(name);
    const preset = custom ? undefined : offeredPresetOf(offer, name);
    if (!adapterOffered(text(provider.adapter), preset)) return NOT_OFFERED_API;
    if (custom) return undefined;
    const signIn = signInConnection({ authMode: text(provider.authMode), preset });
    if (!offered(name, signIn ? "sign-in" : "key")) return NOT_OFFERED;
    // The engine itself refuses a new connection without an address.
    return offeredEndpoint(name, text(provider.baseUrl)) ? undefined : NOT_OFFERED_ADDRESS;
  }
  if (operation === "/api/providers" && method === "PATCH") {
    const name = text(query.get("name")) ?? "";
    if (!adapterOffered(text(body?.adapter), customEndpoint(name, offer.known) ? undefined : offeredPresetOf(offer, name)))
      return NOT_OFFERED_API;
    if (!offeredEndpoint(name, text(body?.baseUrl))) return NOT_OFFERED_ADDRESS;
  }
  for (const name of [text(query.get("name")), text(query.get("provider"))?.toLowerCase(), text(body?.name), text(body?.provider)?.toLowerCase()]) {
    if (!name || customEndpoint(name, offer.known)) continue;
    if (!offered(name)) return NOT_OFFERED;
  }
  return undefined;
}

/** The engine's provider rows. */
export async function engineProviders(engine: EngineProcess): Promise<EngineProvider[]> {
  return records(await engineJson(engine, "/api/providers")).filter(row => typeof row.name === "string") as EngineProvider[];
}

type StoredAccount = ConnectionAccount & { id?: unknown; isMain?: boolean };
/**
 * An account the engine stores and can delete: not its main ChatGPT slot (`isMain`), which is either an empty
 * placeholder or a native Codex sign-in a managed engine never makes, and which the engine does not delete.
 */
const stored = (account: StoredAccount) => typeof account.id === "string" && account.id !== "" && account.isMain !== true;

async function signInAccounts(engine: EngineProcess, provider: string): Promise<StoredAccount[]> {
  try { return records(await engineJson(engine, `/api/oauth/accounts?provider=${encodeURIComponent(provider)}`), "accounts") as StoredAccount[]; }
  catch { return []; }
}

const removalLog = (provider: string, count: number, what: string) =>
  console.log(`[pointer] Removed ${count} ${what}${count === 1 ? "" : "s"} of ${provider}: the provider is no longer offered`);

/**
 * Delete what an owner's engine stores for providers Pointer no longer offers: every sign-in of an
 * unoffered sign-in provider, every ChatGPT pool account (not the engine's main slot, see `stored`), and every
 * unoffered provider the owner added with its keys, and every connection that drives a subscription or agent program
 * through its adapter (storedAdapterOffered), with its keys. The built-in ChatGPT row stays (the engine needs a default provider; it is hidden and never usable).
 * Nothing stored means GET calls only. Returns how many things were removed.
 */
export async function removeUnofferedConnections(engine: EngineProcess): Promise<number> {
  const offer = await engineOffer(engine);
  const rows = await engineProviders(engine);
  let removed = 0;
  const signIns = new Set([...offer.signIns, ...KNOWN_UNLISTED_PROVIDERS]);
  for (const row of rows) if (!offeredRow(row, offer) && signInConnection({ authMode: row.authMode, preset: presetOf(offer, row.name) })
    && row.name !== CHATGPT_CONNECTION) signIns.add(presetOf(offer, row.name)?.oauthProvider ?? row.name);
  for (const provider of signIns) {
    if (offered(provider, "sign-in")) continue;
    let count = 0;
    for (const account of (await signInAccounts(engine, provider)).filter(stored))
      if (await engineCall(engine, `/api/oauth/accounts?provider=${encodeURIComponent(provider)}&id=${encodeURIComponent(account.id as string)}`, "DELETE")) count++;
    if (count) { removalLog(provider, count, "stored sign-in"); removed += count; }
  }
  const chatgpt = await engineJson(engine, "/api/codex-auth/accounts").then(value => records(value, "accounts") as StoredAccount[], () => []);
  let chatgptCount = 0;
  for (const account of chatgpt.filter(stored))
    if (await engineCall(engine, `/api/codex-auth/accounts?id=${encodeURIComponent(account.id as string)}`, "DELETE")) chatgptCount++;
  if (chatgptCount) { removalLog("ChatGPT", chatgptCount, "stored sign-in"); removed += chatgptCount; }
  for (const row of rows) {
    if (row.name === CHATGPT_CONNECTION || (offeredRow(row, offer) && storedAdapterOffered(row, offer))) continue;
    const keys = await engineJson(engine, `/api/providers/keys?name=${encodeURIComponent(row.name)}`)
      .then(value => records(value, "keys"), () => []);
    let count = 0;
    for (const key of keys) if (typeof key.id === "string"
      && await engineCall(engine, `/api/providers/keys?name=${encodeURIComponent(row.name)}&id=${encodeURIComponent(key.id)}`, "DELETE")) count++;
    if (count) removalLog(row.name, count, "stored key");
    const deleted = await engineCall(engine, `/api/providers?name=${encodeURIComponent(row.name)}`, "DELETE");
    if (deleted) removalLog(row.name, 1, "connection");
    else console.log(`[pointer] Could not remove the connection of ${row.name}, which is no longer offered`);
    removed += count + (deleted ? 1 : 0);
  }
  return removed;
}

/** Ask an engine to read a provider's models now: it keeps a list for minutes. True when the engine has read them (or never does). */
export async function refreshEngineModels(engine: EngineProcess, name: string): Promise<boolean> {
  const response = await engine.management("/api/model-discovery/refresh", { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: name }) });
  if (!response.ok) { await response.body?.cancel(); return false; }
  // The engine answers 200 for a read that failed as well, also while it waits 30 s after a failure. A record with
  // its own fixed list has nothing to read (`applicable: false`).
  const answer = await response.json() as { applicable?: unknown; discovery?: { status?: unknown } } | null;
  return answer?.applicable === false || answer?.discovery?.status === "ok";
}

/** Whether each engine provider row can serve models now (the rule in `connectionUsable`). */
export async function usableConnections(engine: EngineProcess, rows: readonly EngineProvider[], offer: EngineOffer): Promise<Map<string, boolean>> {
  const usable = new Map<string, boolean>();
  for (const row of rows) {
    const preset = offeredPresetOf(offer, row.name);
    const custom = customEndpoint(row.name, offer.known);
    const signIn = !custom && signInConnection({ authMode: row.authMode, preset });
    const accounts = signIn && offered(row.name, "sign-in") ? await signInAccounts(engine, preset?.oauthProvider ?? row.name) : undefined;
    usable.set(row.name, connectionUsable({ ...row, preset, accounts, custom }));
  }
  return usable;
}

/**
 * The engine sends image and transcription jobs to its ChatGPT connection whenever that is on, and refuses to
 * turn off its default provider, which is ChatGPT. So while the owner's OpenAI API key is usable it becomes the
 * default and ChatGPT goes off; when the key goes, the default moves away from it first (see releaseDefault).
 * Returns whether anything changed.
 */
export async function alignMediaDefault(engine: EngineProcess, rows: readonly EngineProvider[], usable: ReadonlyMap<string, boolean>): Promise<boolean> {
  const chatgpt = rows.find(row => row.name === CHATGPT_CONNECTION);
  if (!chatgpt) return false;
  if (usable.get(OPENAI_KEY_CONNECTION) && !chatgpt.disabled) {
    if (!await engineCall(engine, `/api/providers?name=${OPENAI_KEY_CONNECTION}`, "PATCH", { setDefault: true })
      || !await engineCall(engine, `/api/providers?name=${CHATGPT_CONNECTION}`, "PATCH", { disabled: true }))
      throw new Error("The OpenAI API key could not take image and transcription jobs");
    return true;
  }
  // A key that is still there but no longer usable (turned off, or its key removed) may be the default.
  if (!usable.get(OPENAI_KEY_CONNECTION) && chatgpt.disabled && rows.some(row => row.name === OPENAI_KEY_CONNECTION)) {
    return await releaseDefault(engine, OPENAI_KEY_CONNECTION, rows) !== undefined;
  }
  return false;
}

/** Why a connection cannot be removed or paused now. */
export class MediaDefaultError extends Error {}

/**
 * Before a connection is removed or paused: the engine refuses to turn off its default or to delete its default with
 * no enabled replacement. While ChatGPT's row is on it is normally the default and nothing needs to move. Once an
 * OpenAI API key took the default (see alignMediaDefault) any connection may be it, so when `leaving` is the
 * engine's default another enabled connection takes it: the OpenAI API key first, else any other, else ChatGPT's
 * row when it is on. Only when `leaving` is the last enabled one does ChatGPT come back on as the default; the engine
 * checks ChatGPT's address first, so where DNS is slow or blocks it that is retried once and otherwise refused with a
 * clear message, never a stuck connection. Returns how to put things back when the engine then refuses the request
 * itself (a model group still uses the provider, say), or undefined when nothing moved.
 */
export async function releaseDefault(engine: EngineProcess, leaving: string, known?: readonly EngineProvider[]): Promise<(() => Promise<void>) | undefined> {
  const rows = known ?? await engineProviders(engine);
  const chatgpt = rows.find(row => row.name === CHATGPT_CONNECTION);
  const chatgptOn = Boolean(chatgpt && !chatgpt.disabled);
  // An engine that cannot say: ChatGPT's row is the default while it is on, else assume `leaving` is.
  const current = await engine.defaultProvider().catch(() => undefined) ?? (chatgptOn ? CHATGPT_CONNECTION : leaving);
  if (current !== leaving) return undefined;
  const giveBack = (chatgptTurnedOn: boolean) => async () => {
    await engineCall(engine, `/api/providers?name=${encodeURIComponent(leaving)}`, "PATCH", { setDefault: true });
    if (chatgptTurnedOn) await engineCall(engine, `/api/providers?name=${CHATGPT_CONNECTION}`, "PATCH", { disabled: true });
  };
  const others = rows.filter(row => !row.disabled && row.name !== leaving && row.name !== CHATGPT_CONNECTION);
  const next = others.find(row => row.name === OPENAI_KEY_CONNECTION)?.name ?? others[0]?.name ?? (chatgptOn ? CHATGPT_CONNECTION : undefined);
  if (next) {
    if (await engineCall(engine, `/api/providers?name=${encodeURIComponent(next)}`, "PATCH", { setDefault: true })) return giveBack(false);
    throw new MediaDefaultError("The connection could not be changed now; try again");
  }
  if (chatgpt) for (let attempt = 0; attempt < 2; attempt++) {
    if (await engineCall(engine, `/api/providers?name=${CHATGPT_CONNECTION}`, "PATCH", { disabled: false })
      && await engineCall(engine, `/api/providers?name=${CHATGPT_CONNECTION}`, "PATCH", { setDefault: true })) return giveBack(true);
  }
  throw new MediaDefaultError("This is the only connection left: add another provider first, then remove or pause this one");
}
