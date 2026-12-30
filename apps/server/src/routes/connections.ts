import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { EngineCapacityError, isManagementOperation } from "@pointer/engine";
import type { AuthUser } from "../middleware/auth";
import { enginePool, initialEngineConfig } from "../services/engine";
import { syncEngineCatalog } from "../services/engine-catalog";
import {
  OPENAI_KEY_CONNECTION, connectionRefusal, engineOffer, engineProviders, offeredPresets, offeredRow, offeredSignIns, releaseDefault, MediaDefaultError,
  usableConnections,
  type EnginePreset, type EngineProvider,
} from "../services/engine-connections";
import { customEndpoint, offered } from "@pointer/contracts/offered-providers";
import {
  APP_PROVIDER_PREFIX, formatProviderFile, fromEngineProvider, parseProviderFile, toEngineProvider, type EngineProviderRow,
} from "@pointer/contracts/provider-file";
import { keyStates, saveKeyState } from "../services/key-state";
import { pauseAppProvider } from "../services/app-providers";
import { ownerAppProviders } from "../services/app-provider-display";

const APP_PROTECTED = "This provider comes from an app in the Market: remove the app in the Market to remove it";

/**
 * Which app provider a request would change, when it would: a provider's row or its keys. Reading, testing and the
 * person's own model settings stay open.
 */
function appProviderTarget(method: string, operation: string, query: URLSearchParams, body: Record<string, unknown> | undefined) {
  if (method === "GET" || method === "HEAD") return undefined;
  if (operation !== "/api/providers" && !operation.startsWith("/api/providers/keys")) return undefined;
  const names = [query.get("name"), body?.name].map(value => typeof value === "string" ? value.trim() : "");
  return names.find(name => name.startsWith(APP_PROVIDER_PREFIX));
}

/** Engine lists Pointer narrows to the providers it offers. */
const offeredLists = new Set(["/api/provider-presets", "/api/oauth/providers", "/api/key-providers", "/api/providers", "/api/models"]);

/**
 * An engine list with only the providers Pointer offers (and the owner's Custom endpoints); models only of the
 * connections in `usable` (the catalog's rule: a provider's models appear once it is set up).
 */
export function offeredList(operation: string, value: Record<string, unknown> | unknown[], offer: Awaited<ReturnType<typeof engineOffer>>,
  usable: ReadonlySet<string> = new Set()) {
  const list = (field: string) => Array.isArray((value as Record<string, unknown>)[field]) ? (value as Record<string, unknown[]>)[field]! : [];
  if (operation === "/api/provider-presets") return { ...value, providers: offeredPresets(list("providers") as EnginePreset[]) };
  if (operation === "/api/oauth/providers") return { ...value, providers: offeredSignIns(list("providers").filter((id): id is string => typeof id === "string")) };
  if (operation === "/api/key-providers") return { ...value, providers: (list("providers") as Array<{ id?: unknown }>)
    .filter(row => typeof row.id === "string" && offered(row.id, "key")) };
  if (operation === "/api/models") return (Array.isArray(value) ? value : []).filter(row => row && typeof row === "object"
    && typeof (row as { provider?: unknown }).provider === "string" && usable.has((row as { provider: string }).provider)
    && (customEndpoint((row as { provider: string }).provider, offer.known) || offered((row as { provider: string }).provider)));
  return (Array.isArray(value) ? value : []).filter(row => row && typeof row === "object"
    && typeof (row as EngineProvider).name === "string" && offeredRow(row as EngineProvider, offer));
}

// app.ts authenticates and authorizes this surface before acquiring an engine.
// An owner cannot be selected through the URL, query, or request body.
const app = new Hono<{ Variables: { user: AuthUser } }>();
app.use("*", bodyLimit({ maxSize: 1024 * 1024 }));
app.post("/sync", async c => {
  const owner = c.get("user")?.ownerUserId;
  if (!owner) return c.json({ error: "Account owner required" }, 403);
  const input = await c.req.json().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input) || (input.reference !== undefined && typeof input.reference !== "boolean"))
    return c.json({ error: "A JSON object with an optional reference boolean is required" }, 400);
  try { return c.json(await syncEngineCatalog(owner, input.reference !== false)); }
  catch { return c.json({ error: "Model discovery could not finish; retry shortly" }, 502); }
});
/**
 * "Add from a file", first step: what a provider file would add (each entry's engine body, which the screen then sends
 * through `POST /providers` like the Custom form), or every problem with its field path. Nothing is changed here, and
 * the screen needs no YAML reader of its own.
 */
app.post("/provider-file/read", async c => {
  const input = await c.req.json().catch(() => null) as { text?: unknown } | null;
  if (!input || typeof input !== "object" || typeof input.text !== "string")
    return c.json({ error: "A JSON object with the file's text is required" }, 400);
  const parsed = parseProviderFile(input.text);
  if (!parsed.ok) return c.json({ ok: false, problems: parsed.problems });
  return c.json({ ok: true, providers: parsed.file.providers.map(entry => ({
    name: entry.name, api: entry.api, baseUrl: entry.base_url, hasKey: Boolean(entry.key),
    models: entry.models ?? null, defaultModel: entry.default_model ?? null, privateNetwork: entry.private_network,
    body: toEngineProvider(entry),
  })) }, 200, { "cache-control": "no-store" });
});

/**
 * "Save as a file": one of the owner's Custom endpoints as a provider file (youeye.ai-provider.v1), without its key
 * unless `withKey` is set. Providers from a preset, a sign-in or an app are not files.
 */
app.post("/provider-file", async c => {
  const owner = c.get("user")?.ownerUserId;
  if (!owner) return c.json({ error: "Account owner required" }, 403);
  const input = await c.req.json().catch(() => null) as { name?: unknown; withKey?: unknown } | null;
  if (!input || typeof input !== "object" || Array.isArray(input) || typeof input.name !== "string" || !input.name.trim()
    || (input.withKey !== undefined && typeof input.withKey !== "boolean"))
    return c.json({ error: "A JSON object with a provider name and an optional withKey boolean is required" }, 400);
  const name = input.name.trim();
  if (name.startsWith(APP_PROVIDER_PREFIX)) return c.json({ error: APP_PROTECTED, code: "managed_resource_protected" }, 409);
  try {
    return await enginePool.run(owner, initialEngineConfig, async engine => {
      const offer = await engineOffer(engine);
      const row = (await engineProviders(engine)).find(provider => provider.name === name) as (EngineProvider & EngineProviderRow) | undefined;
      if (!row || !customEndpoint(name, offer.known))
        return c.json({ error: "Only an endpoint you added (Custom) can be saved as a file" }, 404);
      const secrets = input.withKey === true ? await engine.providerSecrets(name) : {};
      const file = formatProviderFile([fromEngineProvider(row, secrets)]);
      const filename = `${fromEngineProvider(row).id}.yaml`;
      return c.json({ file, filename }, 200, { "cache-control": "no-store" });
    });
  } catch (error) {
    if (error instanceof EngineCapacityError)
      return c.json({ error: "Connection capacity is busy; retry shortly" }, 503, { "retry-after": "5" });
    return c.json({ error: "Connection service unavailable" }, 502);
  }
});
app.all("/*", async c => {
  const url = new URL(c.req.url);
  const path = "/api" + url.pathname.slice("/api/connections".length) + url.search;
  // Visibility belongs to Pointer groups, not a second public engine switch.
  if (path.split("?")[0] === "/api/model-visibility") return c.json({ error: "Unsupported provider operation" }, 404);
  if (path.split("?")[0] === "/api/combos" && c.req.method !== "GET")
    return c.json({ error: "Configure routing through a Pointer group" }, 403);
  if (!isManagementOperation(path, c.req.method))
    return c.json({ error: "Unsupported connection operation" }, 404);
  const owner = c.get("user")?.ownerUserId;
  if (!owner) return c.json({ error: "Account owner required" }, 403);
  const hasBody = c.req.method !== "GET" && c.req.method !== "HEAD";
  if (hasBody && c.req.method !== "DELETE" && !c.req.header("content-type")?.startsWith("application/json"))
    return c.json({ error: "A JSON request body is required" }, 415);
  const body = hasBody ? await c.req.text() : undefined;
  let submitted: Record<string, unknown> | undefined;
  if (body) {
    try {
      const value = JSON.parse(body);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
      submitted = value;
    } catch { return c.json({ error: "A JSON object is required" }, 400); }
  }
  const method = c.req.method;
  const operation = path.split("?")[0]!;
  // App providers go with their app: a new `app-*` is refused, and one of the person's may only be paused or resumed.
  const appName = appProviderTarget(method, operation, url.searchParams, submitted);
  const appPause = appName && method === "PATCH" && operation === "/api/providers" && submitted
    && Object.keys(submitted).length === 1 && typeof submitted.disabled === "boolean";
  if (appName && method === "POST" && operation === "/api/providers")
    return c.json({ error: APP_PROTECTED, code: "managed_resource_protected" }, 409);
  try {
    if (appPause && (await ownerAppProviders(owner)).has(appName)) {
      const response = await pauseAppProvider(owner, appName, submitted!.disabled as boolean).catch(error => {
        if (error instanceof MediaDefaultError) return Response.json({ error: error.message }, { status: 409 });
        throw error;
      });
      return new Response(response.body, { status: response.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
    }
    const response = await enginePool.run(owner, initialEngineConfig, async engine => {
      // Pointer offers only the providers on its list (@pointer/contracts/offered-providers), here as well as on screen.
      const offer = await engineOffer(engine);
      const refusal = connectionRefusal(method, operation, url.searchParams, submitted, offer);
      if (refusal) return Response.json({ error: refusal }, { status: 403 });
      if (appName) {
        const mine = (await ownerAppProviders(owner)).has(appName);
        if (mine) return Response.json({ error: APP_PROTECTED, code: "managed_resource_protected" }, { status: 409 });
      }
      // The engine refuses to turn off its default or delete it with no enabled replacement; once an OpenAI API key
      // has turned ChatGPT's row off, any connection may be the default, so the default moves away from it first, and
      // back when the engine refuses the request for another reason (a model group still uses the provider).
      const leaving = url.searchParams.get("name")?.trim();
      let giveBack: (() => Promise<void>) | undefined;
      if (operation === "/api/providers" && leaving && (method === "DELETE" || method === "PATCH" && submitted?.disabled === true)) {
        try { giveBack = await releaseDefault(engine, leaving); } catch (error) {
          if (error instanceof MediaDefaultError) return Response.json({ error: error.message }, { status: 409 });
          throw error;
        }
      }
      // Replacing a Custom endpoint from a file without a key (`keepKey`): the engine writes the whole row again, so
      // the saved key, and the saved headers when the file has none (a file saved without its key has none), are read
      // back and sent with it. The flag itself is never passed on.
      let forwarded = body;
      if (submitted && Object.hasOwn(submitted, "keepKey")) {
        const { keepKey, ...rest } = submitted;
        const provider = rest.provider && typeof rest.provider === "object" && !Array.isArray(rest.provider)
          ? rest.provider as Record<string, unknown> : undefined;
        const name = typeof rest.name === "string" ? rest.name.trim() : "";
        if (method === "POST" && operation === "/api/providers" && keepKey === true && provider && !provider.apiKey
          && name && customEndpoint(name, offer.known)) {
          const saved = await engine.providerSecrets(name);
          const { keyOptional: _optional, ...kept } = provider;
          const noHeaders = !kept.headers || typeof kept.headers !== "object" || !Object.keys(kept.headers).length;
          rest.provider = {
            ...(saved.key ? kept : provider),
            ...(saved.key ? { apiKey: saved.key } : {}),
            ...(noHeaders && saved.headers ? { headers: saved.headers } : {}),
          };
        }
        forwarded = JSON.stringify(rest);
      }
      let response: Response;
      try {
        response = await engine.management(path, {
          method, headers: { "content-type": "application/json" },
          body: forwarded || undefined, signal: c.req.raw.signal,
        });
      } catch (error) { await giveBack?.(); throw error; }
      if (!response.ok) await giveBack?.();
      if (response.ok && method === "GET" && offeredLists.has(operation)) {
        const value = await response.json() as Record<string, unknown> | unknown[];
        const usable = operation === "/api/models"
          ? new Set([...await usableConnections(engine, await engineProviders(engine), offer)].filter(([, ok]) => ok).map(([name]) => name))
          : undefined;
        const list = offeredList(operation, value, offer, usable);
        // The person's app providers carry their app: its name, icon, whether it runs and whether they paused it.
        if (operation === "/api/providers" && Array.isArray(list)) {
          const [apps, keys] = await Promise.all([ownerAppProviders(owner), keyStates(owner)]);
          return Response.json(list.map(row => {
            const { name } = row as EngineProvider;
            const app = apps.get(name), keyState = keys.get(name);
            return app ? { ...(row as object), app } : keyState ? { ...(row as object), keyState } : row;
          }));
        }
        return Response.json(list);
      }
      // With another key nothing is known about it yet.
      const changed = method === "POST" && operation === "/api/providers" || method !== "GET" && operation.startsWith("/api/providers/keys");
      const keyOf = changed && response.ok ? submitted?.name ?? url.searchParams.get("name") : undefined;
      if (typeof keyOf === "string") await saveKeyState(owner, keyOf.trim(), null);
      if (response.ok && operation === "/api/oauth/login" && typeof submitted?.provider === "string")
        enginePool.hold(owner, `oauth:${submitted.provider}`);
      if (response.ok && operation === "/api/oauth/login/cancel" && typeof submitted?.provider === "string")
        enginePool.releaseHold(owner, `oauth:${submitted.provider}`);
      if (response.ok && operation === "/api/oauth/status") {
        const result = await response.clone().json() as { done?: boolean; error?: string };
        if (result.done || result.error) enginePool.releaseHold(owner, `oauth:${url.searchParams.get("provider")}`);
      }
      return response;
    });
    const headers = new Headers({ "cache-control": "no-store" });
    headers.set("content-type", response.headers.get("content-type") ?? "application/json");
    return new Response(response.body, { status: response.status, headers });
  } catch (error) {
    if (error instanceof EngineCapacityError)
      return c.json({ error: "Connection capacity is busy; retry shortly" }, 503, { "retry-after": "5" });
    return c.json({ error: "Connection service unavailable" }, 502);
  }
});

export default app;
