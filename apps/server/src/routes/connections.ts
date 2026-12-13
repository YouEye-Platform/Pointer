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
  try {
    const response = await enginePool.run(owner, initialEngineConfig, async engine => {
      // Pointer offers only the providers on its list (@pointer/contracts/offered-providers), here as well as on screen.
      const offer = await engineOffer(engine);
      const refusal = connectionRefusal(method, operation, url.searchParams, submitted, offer);
      if (refusal) return Response.json({ error: refusal }, { status: 403 });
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
      let response: Response;
      try {
        response = await engine.management(path, {
          method, headers: { "content-type": "application/json" },
          body: body || undefined, signal: c.req.raw.signal,
        });
      } catch (error) { await giveBack?.(); throw error; }
      if (!response.ok) await giveBack?.();
      if (response.ok && method === "GET" && offeredLists.has(operation)) {
        const value = await response.json() as Record<string, unknown> | unknown[];
        const usable = operation === "/api/models"
          ? new Set([...await usableConnections(engine, await engineProviders(engine), offer)].filter(([, ok]) => ok).map(([name]) => name))
          : undefined;
        return Response.json(offeredList(operation, value, offer, usable));
      }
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
