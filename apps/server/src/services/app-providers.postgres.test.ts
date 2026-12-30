import { afterAll, beforeAll, expect, test } from "bun:test";
import { and, asc, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { createStandaloneApp } from "../app";
import { db, schema } from "../db";
import type { ManagementPrincipal } from "../middleware/auth";
import {
  deleteAppProvider, fillEveryonesJobs, processAppProviderOwner, putAppProvider, resyncAppProviderModels, runAppProviderQueue, startAppProviderJobs, appProviderQueueIdle, type AppProviderRunner,
  type PutAppProviderBody,
} from "./app-providers";
import { enginePool, initialEngineConfig } from "./engine";
import { catalogApiProviderSchema, catalogItemSchema } from "./catalog-contracts";
import { syncEngineCatalog } from "./engine-catalog";
import { drainUsageWrites } from "./usage-telemetry";
import { parseProviderFile, replacingProviderBody, toEngineProvider } from "@pointer/contracts/provider-file";

const enabled = process.env.POINTER_ENGINE_POSTGRES_TEST === "1";
if (enabled && !new URL(process.env.DATABASE_URL!).pathname.endsWith("/pointer_engine_test"))
  throw new Error("Engine PostgreSQL acceptance requires its disposable test database");
const check = enabled ? test : test.skip;

const ISSUER = "https://id.box.test";
const KEY = "sk-fixture-app-provider-key";
const servers: Array<ReturnType<typeof Bun.serve>> = [];
const logged: string[] = [];
const restoreLogs: Array<() => void> = [];
let principal: ManagementPrincipal;

/** A stand-in for an app's OpenAI-compatible API: its model list can change and it can be down. */
function fakeApp(options: { models: string[]; key?: string }) {
  const state = { models: options.models, down: false, chats: [] as string[], keys: [] as string[] };
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    state.keys.push(request.headers.get("authorization") ?? "");
    if (state.down) return new Response("down", { status: 503 });
    if (options.key && request.headers.get("authorization") !== `Bearer ${options.key}`) return Response.json({ error: "no key" }, { status: 401 });
    const path = new URL(request.url).pathname;
    if (path === "/v1/models") return Response.json({ object: "list", data: state.models.map(id => ({ id, object: "model" })) });
    if (path === "/v1/chat/completions") {
      const body = await request.json() as { model: string; stream?: boolean };
      state.chats.push(body.model);
      return Response.json({ id: "chatcmpl-app", object: "chat.completion", created: 1, model: body.model,
        choices: [{ index: 0, message: { role: "assistant", content: `answered by ${body.model}` }, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 3, total_tokens: 6 } });
    }
    return new Response("not served", { status: 404 });
  } });
  servers.push(server);
  return { state, url: `http://127.0.0.1:${server.port}/v1` };
}

/** The engine runner the queue uses, counting each engine it reaches and failing the owners in `failing`. */
function countingRunner() {
  const runs: string[] = [];
  const failing = new Set<string>();
  const runner: AppProviderRunner = {
    run: (owner, action) => {
      runs.push(owner);
      if (failing.has(owner)) return Promise.reject(new Error("fixture engine failure"));
      return enginePool.run(owner, initialEngineConfig, action);
    },
    sync: (owner, onRead, onSaved) => syncEngineCatalog(owner, false, onRead, onSaved),
  };
  return { runs, failing, runner };
}

const userOf = async (sub: string) => (await db.select().from(schema.users)
  .where(and(eq(schema.users.externalIssuer, ISSUER), eq(schema.users.externalSubject, sub))).limit(1))[0];

/** The engine's own provider rows for an owner. */
async function engineRows(owner: string) {
  const response = await enginePool.run(owner, initialEngineConfig, engine => engine.management("/api/providers"));
  return await response.json() as Array<{ name: string; disabled?: boolean; baseUrl?: string; hasApiKey?: boolean }>;
}

/** A provider written straight into an owner's engine, as Pointer's own screens never could. */
async function addToEngine(owner: string, name: string, baseUrl: string) {
  const response = await enginePool.run(owner, initialEngineConfig, engine => engine.management("/api/providers", { method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, provider: { adapter: "openai-chat", baseUrl, keyOptional: true, allowPrivateNetwork: true } }) }));
  if (!response.ok) throw new Error(`The engine refused ${name}: ${await response.text()}`);
  await response.text();
}

/** The models of an app provider an owner can use now (an active connection's models). */
async function usableModels(owner: string, engineName: string) {
  return (await db.select({ id: schema.providerModels.providerModelId }).from(schema.providerAccountModels)
    .innerJoin(schema.providerAccounts, eq(schema.providerAccounts.id, schema.providerAccountModels.providerAccountId))
    .innerJoin(schema.providerModels, eq(schema.providerModels.id, schema.providerAccountModels.providerModelId))
    .where(and(eq(schema.providerAccounts.userId, owner), eq(schema.providerAccounts.engineProvider, engineName), eq(schema.providerAccounts.status, "active"))))
    .map(row => row.id).sort();
}

/** The standalone app as `owner` (a YouEye ID person has no local sign-in). */
function appAs(owner: string, mode: ManagementPrincipal["mode"] = "local") {
  const outer = new Hono<{ Variables: { user: ManagementPrincipal } }>();
  outer.use("*", async (c, next) => {
    c.set("user", { ownerUserId: owner, id: owner, email: null, name: "Fixture person", mode, role: "user", permissions: ["*"], requestId: "" } as ManagementPrincipal);
    await next();
  });
  outer.route("/", createStandaloneApp());
  return (path: string, method = "GET", body?: object) => outer.request(path, {
    method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

async function defaultGroupEntries(owner: string) {
  const [group] = await db.select().from(schema.modelGroups).where(and(eq(schema.modelGroups.userId, owner), eq(schema.modelGroups.isDefault, true)));
  return db.select().from(schema.modelGroupEntries).where(eq(schema.modelGroupEntries.groupId, group!.id)).orderBy(asc(schema.modelGroupEntries.position));
}

async function person(owner: string, engineName: string) {
  const [row] = await db.select({ person: schema.managedAppProviderPeople }).from(schema.managedAppProviderPeople)
    .innerJoin(schema.managedAppProviders, eq(schema.managedAppProviders.id, schema.managedAppProviderPeople.providerId))
    .where(and(eq(schema.managedAppProviderPeople.userId, owner), eq(schema.managedAppProviders.engineName, engineName)));
  return row?.person;
}

/** Run the queue until nothing is due (a failure's back-off is cut short only where a test says so). */
async function drain(runner: AppProviderRunner) {
  for (let pass = 0; pass < 4; pass++) await runAppProviderQueue(runner);
}

beforeAll(async () => {
  if (!enabled) return;
  for (const method of ["log", "warn", "error"] as const) {
    const original = console[method];
    console[method] = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); original(...args); };
    restoreLogs.push(() => { console[method] = original; });
  }
  const service = `svc-app-providers-${Date.now()}`;
  await db.insert(schema.users).values({ id: service, kind: "service", email: null, name: "YouEye", passwordHash: null, role: "admin" });
  const integrationId = `int-app-providers-${Date.now()}`;
  await db.insert(schema.platformIntegrations).values({ id: integrationId, kind: "youeye", externalServerId: `box-${Date.now()}`,
    ownerUserId: service, expectedIssuer: ISSUER, expectedAudience: "pointer-management", expectedSubject: "youeye-control" });
  principal = { ownerUserId: service, id: service, email: null, name: "YouEye", mode: "managed", role: "admin",
    permissions: ["applications.provision", "management.read"], integrationId, actorUserId: service,
    actor: { issuer: ISSUER, subject: "youeye-system-lifecycle", displayName: "YouEye system lifecycle" },
    requestId: "req-app-providers" } as ManagementPrincipal;
});

afterAll(async () => {
  if (!enabled) return;
  for (const restore of restoreLogs) restore();
  await drainUsageWrites();
  await enginePool.stop();
  for (const server of servers) server.stop(true);
});

const body = (url: string, people: string[], extra: Partial<PutAppProviderBody> = {}, provider: Record<string, unknown> = {}): PutAppProviderBody => ({
  name: "Ollama", icon: "/market/icons/ollama.png", state: "running", people: people.map(sub => ({ sub })), provider: { base_url: url, ...provider }, ...extra,
});

check("Test model discovers a new or updated app for a person who has never opened Models", async () => {
  const sub = `test-model-${crypto.randomUUID()}`;
  const first = fakeApp({ models: ["first-model"] });
  const updated = fakeApp({ models: ["updated-model"] });
  const externalId = "market:target-fixture";
  const rawModels = async (owner: string) => {
    const response = await appAs(owner, "managed")("/api/test-model/targets");
    expect(response.status).toBe(200);
    const result = await response.json() as { models: Array<{ providers: Array<{ rawModelId: string }> }> };
    return result.models.flatMap(model => model.providers.map(provider => provider.rawModelId));
  };
  await putAppProvider(principal, externalId, body(first.url, [sub]));
  const owner = (await userOf(sub))!.id;
  expect(await rawModels(owner)).toEqual(["first-model"]);

  await putAppProvider(principal, externalId, body(updated.url, [sub]));
  expect(await rawModels(owner)).toEqual(["updated-model"]);

  const [account] = await db.select({ id: schema.providerAccounts.id }).from(schema.providerAccounts)
    .where(and(eq(schema.providerAccounts.userId, owner), eq(schema.providerAccounts.engineProvider, "app-target-fixture")));
  await db.delete(schema.providerAccountModels).where(eq(schema.providerAccountModels.providerAccountId, account!.id));
  expect(await rawModels(owner)).toEqual(["updated-model"]);

  // A restart or update can keep the address and key. The PUT starts a fresh read, which targets joins.
  const stopJobs = startAppProviderJobs();
  try {
    await appProviderQueueIdle();
    updated.state.models = ["same-address-model"];
    await putAppProvider(principal, externalId, body(updated.url, [sub]));
    expect(await rawModels(owner)).toEqual(["same-address-model"]);
  } finally {
    stopJobs();
    await appProviderQueueIdle();
  }

  await deleteAppProvider(principal, externalId);
  expect(await rawModels(owner)).toEqual([]);
}, 60_000);

check("an app's provider reaches everyone it admits, follows the app, and keeps its key to itself", async () => {
  const stamp = Date.now();
  const [ana, ben] = [`ana-${stamp}`, `ben-${stamp}`];
  const ollama = fakeApp({ models: ["qwen3:0.6b"] });
  const { runs, failing, runner } = countingRunner();

  // Two people who never opened YouEye AI: their engines are started by the queue, one at a time.
  const put = await putAppProvider(principal, "market:ollama", body(ollama.url, [ana, ben]));
  expect(put.status).toBe(201);
  expect(put.response.engineName).toBe("app-ollama");
  const [anaUser, benUser] = [await userOf(ana), await userOf(ben)];
  expect(anaUser?.kind).toBe("external");
  await resyncAppProviderModels();
  await drain(runner);
  expect(new Set(runs)).toEqual(new Set([anaUser!.id, benUser!.id]));
  for (const user of [anaUser!, benUser!]) {
    const row = (await engineRows(user.id)).find(candidate => candidate.name === "app-ollama");
    expect(row?.disabled).toBeFalsy();
    expect(await usableModels(user.id, "app-ollama")).toEqual(["qwen3:0.6b"]);
  }
  const asAna = appAs(anaUser!.id);
  const catalogResponse = await asAna("/api/catalog?availability=available&pageSize=100");
  expect(catalogResponse.status).toBe(200);
  const catalog = await catalogResponse.json() as { items: unknown[] };
  const items = catalog.items.map(item => catalogItemSchema.parse(item));
  const model = items.find(item => item.providers.some(provider => provider.providerName === "app-ollama" && provider.available));
  expect(model).toBeDefined();
  const providerId = model!.providers.find(provider => provider.providerName === "app-ollama" && provider.available)!.providerId;
  const detailResponse = await asAna(`/api/catalog/detail?slug=${encodeURIComponent(model!.slug)}`);
  expect(detailResponse.status).toBe(200);
  const detail = await detailResponse.json() as { providers: unknown[] };
  expect(detail.providers.map(provider => catalogApiProviderSchema.parse(provider))).toEqual(model!.providers);

  const providerIcons = async (owner: string) => {
    const response = await appAs(owner)("/api/catalog/provider-icons");
    expect(response.status).toBe(200);
    return (await response.json() as { icons: Record<string, string> }).icons;
  };
  expect(await providerIcons(anaUser!.id)).toEqual({ [providerId]: "/market/icons/ollama.png" });
  expect(await providerIcons(benUser!.id)).not.toHaveProperty(providerId);
  expect(await (await asAna("/api/catalog/provider-icons")).json()).toHaveProperty("names", { "app-ollama": "Ollama" });

  const connections = async () => {
    const response = await appAs(anaUser!.id)("/api/connections/providers");
    expect(response.status).toBe(200);
    return response.json();
  };
  expect(await connections()).toContainEqual(expect.objectContaining({ name: "app-ollama",
    app: expect.objectContaining({ icon: "/market/icons/ollama.png" }) }));
  const { icon: _icon, ...withoutIcon } = body(ollama.url, [ana, ben]);
  await putAppProvider(principal, "market:ollama", withoutIcon);
  expect(await connections()).toContainEqual(expect.objectContaining({ name: "app-ollama",
    app: expect.objectContaining({ icon: null }) }));
  expect(await providerIcons(anaUser!.id)).toEqual({});
  await putAppProvider(principal, "market:ollama", body(ollama.url, [ana, ben]));
  await drain(runner);

  // The same PUT again: nothing to do, no engine reached.
  runs.length = 0;
  expect((await putAppProvider(principal, "market:ollama", body(ollama.url, [ana, ben]))).status).toBe(200);
  await drain(runner);
  expect(runs).toEqual([]);

  // A model the app gets later reaches both catalogs after one re-read; a re-read with no change reaches no engine.
  ollama.state.models = ["qwen3:0.6b", "llama3.2:1b"];
  expect((await resyncAppProviderModels()).changed).toBe(1);
  await drain(runner);
  for (const user of [anaUser!, benUser!]) expect(await usableModels(user.id, "app-ollama")).toEqual(["llama3.2:1b", "qwen3:0.6b"]);
  runs.length = 0;
  expect((await resyncAppProviderModels()).changed).toBe(0);
  await drain(runner);
  expect(runs).toEqual([]);
  // The app down during a pass: nothing is removed.
  ollama.state.down = true;
  expect((await resyncAppProviderModels()).changed).toBe(0);
  await drain(runner);
  ollama.state.down = false;
  expect(await usableModels(anaUser!.id, "app-ollama")).toEqual(["llama3.2:1b", "qwen3:0.6b"]);

  // One person's engine fails: the other is done, the first waits and is tried again.
  failing.add(anaUser!.id);
  await putAppProvider(principal, "market:ollama", body(ollama.url, [ana, ben], { state: "stopped" }));
  await runAppProviderQueue(runner);
  expect((await engineRows(benUser!.id)).find(row => row.name === "app-ollama")?.disabled).toBe(true);
  const waiting = await person(anaUser!.id, "app-ollama");
  expect(waiting?.attempts).toBe(1);
  expect(waiting!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 20_000);
  runs.length = 0;
  await runAppProviderQueue(runner);
  expect(runs).toEqual([]);
  failing.clear();
  await db.update(schema.managedAppProviderPeople).set({ nextAttemptAt: new Date() }).where(eq(schema.managedAppProviderPeople.userId, anaUser!.id));
  await drain(runner);
  // Stopped: off in both engines and its models unavailable.
  for (const user of [anaUser!, benUser!]) {
    expect((await engineRows(user.id)).find(row => row.name === "app-ollama")?.disabled).toBe(true);
    expect(await usableModels(user.id, "app-ollama")).toEqual([]);
  }
  // Running again: back.
  await putAppProvider(principal, "market:ollama", body(ollama.url, [ana, ben]));
  await drain(runner);
  for (const user of [anaUser!, benUser!]) expect(await usableModels(user.id, "app-ollama")).toEqual(["llama3.2:1b", "qwen3:0.6b"]);

  // A person's pause (through their own provider screen) survives a PUT; changing or removing it is refused.
  const asBen = appAs(benUser!.id);
  const pausedByBen = await asBen("/api/connections/providers?name=app-ollama", "PATCH", { disabled: true });
  expect(pausedByBen.status).toBe(200);
  await pausedByBen.text(); // the engine stays in use until its answer is read
  expect((await engineRows(benUser!.id)).find(row => row.name === "app-ollama")?.disabled).toBe(true);
  for (const [path, method, payload] of [
    ["/api/connections/providers?name=app-ollama", "DELETE", undefined],
    ["/api/connections/providers?name=app-ollama", "PATCH", { baseUrl: "http://127.0.0.1:1/v1" }],
    ["/api/connections/providers", "POST", { name: "app-ollama", provider: { adapter: "openai-chat", baseUrl: ollama.url, allowPrivateNetwork: true } }],
    ["/api/connections/providers", "POST", { name: "app-other", provider: { adapter: "openai-chat", baseUrl: ollama.url, allowPrivateNetwork: true } }],
    ["/api/connections/providers/keys", "POST", { name: "app-ollama", key: "sk-person" }],
  ] as const) {
    const response = await asBen(path, method, payload);
    expect(response.status).toBe(409);
    expect((await response.json() as { code: string }).code).toBe("managed_resource_protected");
  }
  const listed = await (await asBen("/api/connections/providers")).json() as Array<{ name: string; app?: { name: string; icon?: string; paused: boolean; state: string } }>;
  expect(listed.find(row => row.name === "app-ollama")?.app).toEqual({ name: "Ollama", icon: "/market/icons/ollama.png", state: "running", paused: true });
  await putAppProvider(principal, "market:ollama", body(ollama.url, [ana, ben], { name: "Ollama at home" }));
  await putAppProvider(principal, "market:ollama", body(`${ollama.url}/`, [ana, ben]));
  await drain(runner);
  expect((await engineRows(benUser!.id)).find(row => row.name === "app-ollama")?.disabled).toBe(true);
  expect((await engineRows(anaUser!.id)).find(row => row.name === "app-ollama")?.disabled).toBeFalsy();
  const resumedByBen = await asBen("/api/connections/providers?name=app-ollama", "PATCH", { disabled: false });
  expect(resumedByBen.status).toBe(200);
  await resumedByBen.text(); // the engine stays in use until its answer is read

  // Taking one person off removes it from their engine only.
  await putAppProvider(principal, "market:ollama", body(ollama.url, [ana]));
  await drain(runner);
  expect((await engineRows(benUser!.id)).some(row => row.name === "app-ollama")).toBe(false);
  expect((await engineRows(anaUser!.id)).some(row => row.name === "app-ollama")).toBe(true);
  expect(await usableModels(benUser!.id, "app-ollama")).toEqual([]);

  // A keyed app: the engine gets the key; no response, log line or audit entry holds it.
  const litellm = fakeApp({ models: ["mock-gpt"], key: KEY });
  const keyed = await putAppProvider(principal, "market:litellm", { ...body(litellm.url, [ben], { name: "LiteLLM" }, { key: KEY }) });
  await resyncAppProviderModels();
  await drain(runner);
  expect((await engineRows(benUser!.id)).find(row => row.name === "app-litellm")?.hasApiKey).toBe(true);
  expect(await usableModels(benUser!.id, "app-litellm")).toEqual(["mock-gpt"]);
  expect(litellm.state.keys.filter(value => value === `Bearer ${KEY}`).length).toBeGreaterThan(1);
  expect(keyed.response.provider.hasKey).toBe(true);
  const audit = await db.select().from(schema.managementAudit).where(eq(schema.managementAudit.integrationId, principal.integrationId!));
  expect(audit.length).toBeGreaterThan(0);
  const stored = await db.select().from(schema.managedAppProviders).where(eq(schema.managedAppProviders.externalId, "market:litellm"));
  for (const text of [JSON.stringify(keyed), JSON.stringify(audit), logged.join("\n"), JSON.stringify(stored[0]!.config),
    JSON.stringify(await (await appAs(benUser!.id)("/api/connections/providers")).json())])
    expect(text).not.toContain(KEY);

  // DELETE removes it from every engine; an engine that still holds it (restored from an older copy) loses it when it
  // starts, because its record stays as a tombstone.
  await deleteAppProvider(principal, "market:ollama");
  await drain(runner);
  expect((await engineRows(anaUser!.id)).some(row => row.name === "app-ollama")).toBe(false);
  await addToEngine(anaUser!.id, "app-ollama", ollama.url);
  expect((await engineRows(anaUser!.id)).some(row => row.name === "app-ollama")).toBe(true);
  // Two other owners take both engine slots, so Ana's engine stops; her next use starts it again.
  for (const other of [`other-a-${stamp}`, `other-b-${stamp}`]) await enginePool.run(other, initialEngineConfig, async () => new Response(null));
  expect((await engineRows(anaUser!.id)).some(row => row.name === "app-ollama")).toBe(false);
  await deleteAppProvider(principal, "market:litellm");
  await drain(runner);
}, 300_000);

check("a provider the engine refuses waits by itself, and a queue turn never turns a pause back on", async () => {
  const stamp = Date.now();
  const fay = `fay-${stamp}`;
  const good = fakeApp({ models: ["good-model"] });
  const bad = fakeApp({ models: ["bad-model"] });
  // The engine refuses every write of app-refused (as it would an address or header it does not take).
  let refuse = true;
  let gate: Promise<void> | undefined;
  const runner: AppProviderRunner = {
    run: async (owner, action) => {
      await gate;
      return enginePool.run(owner, initialEngineConfig, engine => action(Object.assign(Object.create(engine), {
        management: (path: string, init: RequestInit = {}) => refuse && init.method === "POST" && path === "/api/providers"
          && String(init.body).includes('"app-refused"')
          ? Promise.resolve(Response.json({ error: "fixture refusal" }, { status: 400 }))
          : engine.management(path, init),
      })));
    },
    sync: (owner, onRead, onSaved) => syncEngineCatalog(owner, false, onRead, onSaved),
  };
  // Fay's engine is running (an engine start puts every app provider right by itself, past this runner).
  await putAppProvider(principal, "market:good", body(good.url, [fay], { name: "Good" }));
  const fayUser = await userOf(fay);
  await drain(runner);
  expect((await engineRows(fayUser!.id)).some(row => row.name === "app-good")).toBe(true);
  // Two changes in one turn: the refused one does not hold up the other.
  await putAppProvider(principal, "market:refused", body(bad.url, [fay], { name: "Refused" }));
  await putAppProvider(principal, "market:good", body(good.url, [fay], { name: "Good", state: "stopped" }));
  await resyncAppProviderModels();
  await runAppProviderQueue(runner);
  expect((await engineRows(fayUser!.id)).find(row => row.name === "app-good")?.disabled).toBe(true);
  // The other app's provider went ahead; only the refused one waits.
  expect((await engineRows(fayUser!.id)).some(row => row.name === "app-good")).toBe(true);
  expect((await engineRows(fayUser!.id)).some(row => row.name === "app-refused")).toBe(false);
  expect((await person(fayUser!.id, "app-good"))?.attempts).toBe(0);
  const waiting = await person(fayUser!.id, "app-refused");
  expect(waiting?.attempts).toBe(1);
  expect(waiting!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 20_000);
  expect(logged.some(line => line.includes("refused app-refused"))).toBe(true);
  refuse = false;
  await db.update(schema.managedAppProviderPeople).set({ nextAttemptAt: new Date() }).where(eq(schema.managedAppProviderPeople.userId, fayUser!.id));
  await drain(runner);
  expect((await engineRows(fayUser!.id)).some(row => row.name === "app-refused")).toBe(true);

  // A queue turn reads Fay's rows, then her pause arrives before it reaches her engine: the pause waits for the turn
  // and wins, so the provider stays off.
  await putAppProvider(principal, "market:good", body(good.url, [fay], { name: "Good, running again" }));
  let open!: () => void;
  gate = new Promise(resolve => { open = resolve; });
  const turn = runAppProviderQueue(runner);
  await Bun.sleep(200);
  const pause = appAs(fayUser!.id)("/api/connections/providers?name=app-good", "PATCH", { disabled: true });
  await Bun.sleep(200);
  open();
  gate = undefined;
  await turn;
  const paused = await pause;
  expect(paused.status).toBe(200);
  await paused.text(); // the engine stays in use until its answer is read
  await drain(runner);
  expect((await engineRows(fayUser!.id)).find(row => row.name === "app-good")?.disabled).toBe(true);
  expect((await person(fayUser!.id, "app-good"))?.paused).toBe(true);
  await deleteAppProvider(principal, "market:good");
  await deleteAppProvider(principal, "market:refused");
  await drain(runner);
}, 300_000);

check("a person who had no working provider gets one of the app's chat models picked, once", async () => {
  const stamp = Date.now();
  const [cleo, dan, eve] = [`cleo-${stamp}`, `dan-${stamp}`, `eve-${stamp}`];
  const { runner } = countingRunner();
  // An app with no models yet (Ollama before its first pull).
  const ollama = fakeApp({ models: [] });
  await putAppProvider(principal, "market:ollama-pick", body(ollama.url, [cleo, dan]));
  const [cleoUser, danUser] = [await userOf(cleo), await userOf(dan)];
  // Dan already has a working provider of his own.
  const custom = fakeApp({ models: ["home-model"] });
  await addToEngine(danUser!.id, "home-lab", custom.url);
  await resyncAppProviderModels();
  await drain(runner);
  expect((await person(cleoUser!.id, "app-ollama-pick"))?.pick).toBe("pending");
  expect(await defaultGroupEntries(cleoUser!.id)).toEqual([]);
  expect((await person(danUser!.id, "app-ollama-pick"))?.pick).toBe("none");

  // Models arrive: an embedding model first, then a chat model; the chat model is picked, Dan's group is untouched.
  ollama.state.models = ["nomic-embed-text", "qwen3:0.6b", "llama3.2:1b"];
  await resyncAppProviderModels();
  await drain(runner);
  const picked = await person(cleoUser!.id, "app-ollama-pick");
  expect(picked?.pick).toBe("done");
  expect(picked?.picked).toBe("qwen3:0.6b");
  // The embedding model fills its own list, for Dan too: he chose who chats, and nobody searches yet.
  const entries = (await defaultGroupEntries(cleoUser!.id)).filter(row => !row.modelId.includes("embed"));
  expect(entries).toHaveLength(1);
  expect((await defaultGroupEntries(danUser!.id)).map(row => row.modelId)).toEqual(["app-ollama-pick/nomic-embed-text"]);

  // Apps bound to her default group answer `default` and `utility` (an empty slot) with the picked model.
  const asCleo = appAs(cleoUser!.id);
  const [group] = await db.select().from(schema.modelGroups).where(and(eq(schema.modelGroups.userId, cleoUser!.id), eq(schema.modelGroups.isDefault, true)));
  const instance = await (await asCleo("/api/instances", "POST", { name: "Notes", modelGroupId: group!.id })).json() as { id: string };
  const key = await (await asCleo("/api/keys", "POST", { instanceId: instance.id })).json() as { key: string };
  const standalone = createStandaloneApp();
  for (const model of ["default", "utility"]) {
    const response = await standalone.request("/v1/chat/completions", { method: "POST",
      headers: { authorization: `Bearer ${key.key}`, "content-type": "application/json" },
      body: JSON.stringify({ model, messages: [{ role: "user", content: "hello" }], stream: false }) });
    expect(response.status).toBe(200);
    expect(JSON.stringify(await response.json())).toContain("answered by qwen3:0.6b");
  }

  // The person removes the model; the next change of the app does not add it back.
  await db.delete(schema.modelGroupEntries).where(eq(schema.modelGroupEntries.groupId, entries[0]!.groupId));
  ollama.state.models = ["qwen3:0.6b", "llama3.2:1b", "gemma3:1b"];
  await putAppProvider(principal, "market:ollama-pick", body(ollama.url, [cleo, dan], { state: "stopped" }));
  await drain(runner);
  await putAppProvider(principal, "market:ollama-pick", body(ollama.url, [cleo, dan]));
  await resyncAppProviderModels();
  await drain(runner);
  expect(await defaultGroupEntries(cleoUser!.id)).toEqual([]);

  // A second app for a person with a pick: nothing changes. An app with embedding models only picks nothing.
  const embedOnly = fakeApp({ models: ["nomic-embed-text", "mxbai-embed-large"] });
  await putAppProvider(principal, "market:embedder", body(embedOnly.url, [cleo, eve], { name: "Embedder" }));
  await resyncAppProviderModels();
  await drain(runner);
  expect((await person(cleoUser!.id, "app-embedder"))?.pick).toBe("none");
  const eveUser = await userOf(eve);
  expect((await person(eveUser!.id, "app-embedder"))?.pick).toBe("pending");
  expect((await defaultGroupEntries(eveUser!.id)).map(row => row.modelId)).toEqual(["app-embedder/nomic-embed-text"]);

  // Two apps given at once to a person with nothing: one pick, not none.
  const [fay] = [`fay-${stamp}`];
  const second = fakeApp({ models: ["phi4-mini"] });
  await putAppProvider(principal, "market:ollama-pick", body(ollama.url, [cleo, dan, fay]));
  await putAppProvider(principal, "market:second", body(second.url, [fay], { name: "Second" }));
  await resyncAppProviderModels();
  await drain(runner);
  const fayUser = await userOf(fay);
  const fayPicks = [await person(fayUser!.id, "app-ollama-pick"), await person(fayUser!.id, "app-second")].map(row => row?.pick).sort();
  expect(fayPicks).toEqual(["done", "none"]);
  expect(await defaultGroupEntries(fayUser!.id)).toHaveLength(1);

  for (const id of ["market:ollama-pick", "market:embedder", "market:second"]) await deleteAppProvider(principal, id);
  await drain(runner);
  void processAppProviderOwner;
}, 300_000);

check("an app's first model for a job fills that job once, also for an app from before there were jobs", async () => {
  const stamp = Date.now();
  const [gia, hal] = [`gia-${stamp}`, `hal-${stamp}`];
  const { runner } = countingRunner();
  const studio = fakeApp({ models: ["llama3.2:1b", "whisper-tiny", "nomic-embed-text", "mxbai-embed-large"] });
  await putAppProvider(principal, "market:studio-fill", body(studio.url, [gia, hal], { name: "Studio" }));
  await resyncAppProviderModels();
  await drain(runner);
  const [giaUser, halUser] = [(await userOf(gia))!.id, (await userOf(hal))!.id];
  const names = async (owner: string) => (await defaultGroupEntries(owner)).map(row => row.modelId.split("/").at(-1)).sort();
  const all = ["llama3.2:1b", "nomic-embed-text", "whisper-tiny"];
  expect(await names(giaUser)).toEqual(all);
  expect((await person(giaUser, "app-studio-fill"))?.filled).toEqual({ speech: "whisper-tiny", embedding: "nomic-embed-text" });

  // Removed models stay out, whatever the app does next; a job the app is new at is filled.
  const [group] = await db.select().from(schema.modelGroups).where(and(eq(schema.modelGroups.userId, giaUser), eq(schema.modelGroups.isDefault, true)));
  await db.delete(schema.modelGroupEntries).where(eq(schema.modelGroupEntries.groupId, group!.id));
  studio.state.models = [...studio.state.models, "jina-reranker-v1-tiny-en"];
  await resyncAppProviderModels();
  await drain(runner);
  await fillEveryonesJobs();
  expect(await names(giaUser)).toEqual(["jina-reranker-v1-tiny-en"]);

  // A second app's models find the jobs taken, and are not remembered for later either.
  const second = fakeApp({ models: ["bge-m3", "piper-amy"] });
  await putAppProvider(principal, "market:second-fill", body(second.url, [hal], { name: "Second" }));
  await resyncAppProviderModels();
  await drain(runner);
  expect(await names(halUser)).toEqual([...all, "jina-reranker-v1-tiny-en", "piper-amy"].sort());
  expect((await person(halUser, "app-second-fill"))?.filled).toEqual({ tts: "piper-amy", embedding: null });

  // As an update finds it: the app and its models are there, the jobs were never looked at.
  await db.update(schema.managedAppProviderPeople).set({ filled: null }).where(eq(schema.managedAppProviderPeople.userId, giaUser));
  const stop = startAppProviderJobs();
  try {
    for (let tries = 0; tries < 100 && (await names(giaUser)).length < 3; tries++) await Bun.sleep(50);
    expect(await names(giaUser)).toEqual(["jina-reranker-v1-tiny-en", "nomic-embed-text", "whisper-tiny"]);
  } finally { stop(); await appProviderQueueIdle(); }

  for (const id of ["market:studio-fill", "market:second-fill"]) await deleteAppProvider(principal, id);
  await drain(runner);
}, 120_000);

/** Run the queue, cutting back-offs short, until the owner has these models of the app. The engine itself waits 30 s
 *  after a read of a dead app, so a wait here may take that long. */
async function modelsArrive(owner: string, engineName: string, models: string[], runner: AppProviderRunner, limitMs = 45_000) {
  const until = Date.now() + limitMs;
  for (;;) {
    await runAppProviderQueue(runner);
    const usable = await usableModels(owner, engineName);
    if (JSON.stringify(usable) === JSON.stringify([...models].sort()) || Date.now() > until) return usable;
    await Bun.sleep(1_000);
    await db.update(schema.managedAppProviderPeople).set({ nextAttemptAt: new Date() }).where(eq(schema.managedAppProviderPeople.userId, owner));
  }
}

/** Two other people take both engine slots, so the next use of anyone else's engine starts it afresh. */
async function restartEngines() {
  for (const other of [`slot-a-${crypto.randomUUID()}`, `slot-b-${crypto.randomUUID()}`])
    await enginePool.run(other, initialEngineConfig, async () => new Response(null));
}

check("the models are back after a stop and a start of an app that answers late", async () => {
  const sub = `start-${crypto.randomUUID()}`;
  const app = fakeApp({ models: ["qwen3:1.7b"] });
  const { runs, runner } = countingRunner();
  await putAppProvider(principal, "market:late", body(app.url, [sub]));
  const owner = (await userOf(sub))!.id;
  await resyncAppProviderModels();
  await drain(runner);
  expect(await usableModels(owner, "app-late")).toEqual(["qwen3:1.7b"]);

  await putAppProvider(principal, "market:late", body(app.url, [sub], { state: "stopped" }));
  app.state.down = true;
  await drain(runner);
  expect(await usableModels(owner, "app-late")).toEqual([]);
  // The platform says running before the app answers.
  await putAppProvider(principal, "market:late", body(app.url, [sub]));
  await drain(runner);
  expect(await usableModels(owner, "app-late")).toEqual([]);
  expect((await resyncAppProviderModels()).changed).toBe(0);
  app.state.down = false;
  // The app's list is the one Pointer knew: the person is without its models, so their engine is asked all the same.
  await resyncAppProviderModels();
  expect((await person(owner, "app-late"))?.refreshModels).toBe(true);
  expect(await modelsArrive(owner, "app-late", ["qwen3:1.7b"], runner)).toEqual(["qwen3:1.7b"]);
  // And then no more.
  runs.length = 0;
  await resyncAppProviderModels();
  await drain(runner);
  expect(runs).toEqual([]);
  await deleteAppProvider(principal, "market:late");
  await drain(runner);
}, 120_000);

check("a new model still arrives when the app was down as the engine read its list", async () => {
  const sub = `refresh-${crypto.randomUUID()}`;
  const app = fakeApp({ models: ["qwen3:1.7b"] });
  const writes: string[] = [];
  const { runner: plain } = countingRunner();
  const runner: AppProviderRunner = { ...plain, run: (owner, action) => plain.run(owner, engine => action(Object.assign(Object.create(engine), {
    management: (path: string, init: RequestInit = {}) => {
      if (init.method === "POST") writes.push(path);
      return engine.management(path, init);
    },
  }))) };
  await putAppProvider(principal, "market:flaky", body(app.url, [sub]));
  const owner = (await userOf(sub))!.id;
  await resyncAppProviderModels();
  await drain(runner);
  expect(await usableModels(owner, "app-flaky")).toEqual(["qwen3:1.7b"]);

  // The record changes and the list too, then the app goes down before the engine reads it.
  app.state.models = ["qwen3:1.7b", "qwen3:4b"];
  await resyncAppProviderModels();
  await db.update(schema.managedAppProviderPeople).set({ applied: null }).where(eq(schema.managedAppProviderPeople.userId, owner));
  app.state.down = true;
  writes.length = 0;
  expect((await runAppProviderQueue(runner)).failed).toBe(1);
  const failedAt = Date.now();
  expect(writes).toEqual(["/api/providers", "/api/model-discovery/refresh"]);
  // The engine took the record; only the models are still to be read.
  const waiting = await person(owner, "app-flaky");
  expect(waiting?.applied).not.toBeNull();
  expect(waiting?.refreshModels).toBe(true);
  expect(waiting?.attempts).toBe(1);
  expect(waiting!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 20_000);
  writes.length = 0;

  // A read of the app that fails, then one that answers: the waiting refresh no longer waits out its back-off, only the
  // 30 s in which the engine asks nothing again.
  await db.update(schema.managedAppProviderPeople).set({ attempts: 9, nextAttemptAt: new Date(Date.now() + 3_600_000) })
    .where(eq(schema.managedAppProviderPeople.userId, owner));
  await resyncAppProviderModels();
  expect((await person(owner, "app-flaky"))!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 15_000);
  app.state.down = false;
  await resyncAppProviderModels();
  expect((await person(owner, "app-flaky"))!.nextAttemptAt.getTime()).toBeLessThanOrEqual(failedAt + 31_000);
  expect((await person(owner, "app-flaky"))!.attempts).toBe(0);
  expect(await modelsArrive(owner, "app-flaky", ["qwen3:1.7b", "qwen3:4b"], runner)).toEqual(["qwen3:1.7b", "qwen3:4b"]);
  // The catalog may have read the models in the turn whose refresh still fell into the engine's 30 s: then one more ends it.
  await db.update(schema.managedAppProviderPeople).set({ nextAttemptAt: new Date() }).where(eq(schema.managedAppProviderPeople.userId, owner));
  await drain(runner);
  expect(writes).not.toContain("/api/providers");
  expect((await person(owner, "app-flaky"))?.refreshModels).toBe(false);
  await deleteAppProvider(principal, "market:flaky");
  await drain(runner);
}, 120_000);

check("a catalog sync while the app is down on a fresh engine does not lose its models for good", async () => {
  const sub = `sync-${crypto.randomUUID()}`;
  const app = fakeApp({ models: ["qwen3:1.7b"] });
  const { runner } = countingRunner();
  await putAppProvider(principal, "market:boot", body(app.url, [sub]));
  const owner = (await userOf(sub))!.id;
  await resyncAppProviderModels();
  await drain(runner);
  app.state.down = true;
  await restartEngines();
  // What the Models page asks when it opens.
  expect((await appAs(owner)("/api/connections/sync", "POST", { reference: false })).status).toBe(200);
  expect(await usableModels(owner, "app-boot")).toEqual([]);
  app.state.down = false;
  await resyncAppProviderModels();
  expect(await modelsArrive(owner, "app-boot", ["qwen3:1.7b"], runner)).toEqual(["qwen3:1.7b"]);
  await deleteAppProvider(principal, "market:boot");
  await drain(runner);
}, 120_000);

check("an engine that read the app's list and offers none of it is asked once, not at every read", async () => {
  const sub = `vain-${crypto.randomUUID()}`;
  const app = fakeApp({ models: ["qwen3:1.7b"] });
  const { runs, runner: plain } = countingRunner();
  // The engine reads the app properly and the catalog still gets none of its models.
  let offersNothing = true;
  /** What happens while the engine works, once. */
  let meanwhile: (() => Promise<unknown>) | undefined;
  const runner: AppProviderRunner = { ...plain, sync: async (owner, onRead, onSaved) => {
    const result = await plain.sync(owner, onRead, onSaved);
    const now = meanwhile;
    meanwhile = undefined;
    await now?.();
    if (offersNothing) for (const account of await db.select({ id: schema.providerAccounts.id }).from(schema.providerAccounts)
      .where(and(eq(schema.providerAccounts.userId, owner), eq(schema.providerAccounts.engineProvider, "app-vain"))))
      await db.delete(schema.providerAccountModels).where(eq(schema.providerAccountModels.providerAccountId, account.id));
    return result;
  } };
  await putAppProvider(principal, "market:vain", body(app.url, [sub]));
  const owner = (await userOf(sub))!.id;
  await resyncAppProviderModels();
  await drain(runner);
  expect(await usableModels(owner, "app-vain")).toEqual([]);
  for (let round = 0; round < 3; round++) {
    runs.length = 0;
    await resyncAppProviderModels();
    await drain(runner);
    expect(runs).toEqual([]);
  }
  // Its app starts again (the same record): asked once more, and once only.
  await putAppProvider(principal, "market:vain", body(app.url, [sub]));
  await resyncAppProviderModels();
  await drain(runner);
  expect(runs).toEqual([owner]);
  await resyncAppProviderModels();
  await drain(runner);
  expect(runs).toEqual([owner]);
  // The app starts once more while the engine works: what that turn finds does not count for the new start.
  runs.length = 0;
  await putAppProvider(principal, "market:vain", body(app.url, [sub]));
  await resyncAppProviderModels();
  meanwhile = () => putAppProvider(principal, "market:vain", body(app.url, [sub]));
  await drain(runner);
  expect(runs).toEqual([owner]);
  await resyncAppProviderModels();
  await drain(runner);
  expect(runs).toEqual([owner, owner]);
  // A sync brings the models back, and they are lost again: asked again.
  runs.length = 0;
  await syncEngineCatalog(owner, false);
  expect(await usableModels(owner, "app-vain")).toEqual(["qwen3:1.7b"]);
  await resyncAppProviderModels();
  const [account] = await db.select({ id: schema.providerAccounts.id }).from(schema.providerAccounts)
    .where(and(eq(schema.providerAccounts.userId, owner), eq(schema.providerAccounts.engineProvider, "app-vain")));
  await db.delete(schema.providerAccountModels).where(eq(schema.providerAccountModels.providerAccountId, account!.id));
  await resyncAppProviderModels();
  await drain(runner);
  expect(runs).toEqual([owner]);
  // Its list changes: asked again.
  offersNothing = false;
  app.state.models = ["qwen3:1.7b", "qwen3:4b"];
  await resyncAppProviderModels();
  await drain(runner);
  expect(await usableModels(owner, "app-vain")).toEqual(["qwen3:1.7b", "qwen3:4b"]);
  // A person who paused the app is without its models on purpose.
  const paused = await appAs(owner)("/api/connections/providers?name=app-vain", "PATCH", { disabled: true });
  expect(paused.status).toBe(200);
  await paused.text();
  await appAs(owner)("/api/connections/sync", "POST", { reference: false });
  expect(await usableModels(owner, "app-vain")).toEqual([]);
  runs.length = 0;
  await resyncAppProviderModels();
  await drain(runner);
  expect(runs).toEqual([]);
  await deleteAppProvider(principal, "market:vain");
  await drain(runner);
}, 120_000);

check("a start of the app does not wait out a long back-off of an earlier refresh", async () => {
  const sub = `backoff-${crypto.randomUUID()}`;
  const app = fakeApp({ models: ["qwen3:1.7b"] });
  const { runner } = countingRunner();
  await putAppProvider(principal, "market:backoff", body(app.url, [sub]));
  const owner = (await userOf(sub))!.id;
  await resyncAppProviderModels();
  await drain(runner);
  // The app was away for hours: the refresh waits for its next try in an hour.
  await db.update(schema.managedAppProviderPeople).set({ refreshModels: true, attempts: 9, nextAttemptAt: new Date(Date.now() + 3_600_000) })
    .where(eq(schema.managedAppProviderPeople.userId, owner));
  await resyncAppProviderModels();
  await drain(runner);
  expect((await person(owner, "app-backoff"))?.refreshModels).toBe(true);
  // It starts again with the same record.
  await putAppProvider(principal, "market:backoff", body(app.url, [sub]));
  await resyncAppProviderModels();
  await drain(runner);
  expect(await person(owner, "app-backoff")).toMatchObject({ refreshModels: false, attempts: 0 });
  await deleteAppProvider(principal, "market:backoff");
  await drain(runner);
}, 60_000);

check("a person's turn leaves the engine slot to others while the catalog is rebuilt", async () => {
  const sub = `slot-${crypto.randomUUID()}`;
  const app = fakeApp({ models: ["qwen3:1.7b"] });
  const { runner: plain } = countingRunner();
  const statuses: number[] = [];
  const runner: AppProviderRunner = { ...plain, sync: async (owner, onRead, onSaved) => {
    await plain.sync(owner, onRead, onSaved);
    // Still inside the sync: two other people use both slots at once (an answer that is not read keeps its slot).
    statuses.push(...await othersFindPlaces("slot"));
  } };
  await putAppProvider(principal, "market:slot", body(app.url, [sub]));
  await resyncAppProviderModels();
  await drain(runner);
  expect(statuses.slice(0, 2)).toEqual([200, 200]);
  expect(await usableModels((await userOf(sub))!.id, "app-slot")).toEqual(["qwen3:1.7b"]);
  await deleteAppProvider(principal, "market:slot");
  await drain(plain);
}, 60_000);

check("a turn waits for the person's sync under way before it takes their engine, so others keep theirs", async () => {
  const sub = `behind-${crypto.randomUUID()}`;
  const app = fakeApp({ models: ["qwen3:1.7b"] });
  const { runs, runner } = countingRunner();
  await putAppProvider(principal, "market:behind", body(app.url, [sub]));
  await resyncAppProviderModels();
  await drain(runner);
  const owner = (await userOf(sub))!.id;
  // Something for the turn to do.
  await putAppProvider(principal, "market:behind", body(app.url, [sub], { state: "stopped" }));
  runs.length = 0;
  let sync: Promise<unknown> | undefined;
  let turn: Promise<boolean> | undefined;
  const statuses: number[] = [];
  await db.transaction(async tx => {
    // Another change of the catalog is under way: the person's own sync has read their engine and waits to save.
    await tx.execute(sql`select pg_advisory_xact_lock(1347373902)`);
    await new Promise<void>((resolve, reject) => { sync = syncEngineCatalog(owner, false, resolve); sync.catch(reject); });
    turn = processAppProviderOwner(owner, runner);
    await Bun.sleep(500);
    expect(runs).toEqual([]);
    statuses.push(...await othersFindPlaces("behind"));
  });
  expect(statuses).toEqual([200, 200]);
  await sync;
  expect(await turn).toBe(true);
  expect(runs).toEqual([owner]);
  expect(await usableModels(owner, "app-behind")).toEqual([]);
  await deleteAppProvider(principal, "market:behind");
  await drain(runner);
}, 60_000);

/** Two other people use both engine places at once (an answer that is not read keeps its place). */
async function othersFindPlaces(prefix: string) {
  const others: Response[] = [];
  try {
    for (const other of [`${prefix}-a-${crypto.randomUUID()}`, `${prefix}-b-${crypto.randomUUID()}`])
      others.push(await enginePool.run(other, initialEngineConfig, async () => new Response("held")));
    return others.map(response => response.status);
  } finally { for (const response of others) await response.text(); }
}

check("a sync that starts while a turn has the engine does not make the turn keep it while that sync saves", async () => {
  const sub = `between-${crypto.randomUUID()}`;
  const app = fakeApp({ models: ["qwen3:1.7b"] });
  const { runner: plain } = countingRunner();
  await putAppProvider(principal, "market:between", body(app.url, [sub]));
  await resyncAppProviderModels();
  await drain(plain);
  const owner = (await userOf(sub))!.id;
  await putAppProvider(principal, "market:between", body(app.url, [sub], { state: "stopped" }));
  let sync: Promise<unknown> | undefined;
  let left!: () => void;
  const engineLeft = new Promise<void>(resolve => { left = resolve; });
  const runner: AppProviderRunner = { ...plain, run: async (owner, action) => {
    const response = await plain.run(owner, async engine => {
      // The person opens their connections now: that sync reads the engine and waits to save.
      await new Promise<void>((resolve, reject) => { sync = syncEngineCatalog(owner, false, resolve); sync.catch(reject); });
      return action(engine);
    });
    left();
    return response;
  } };
  let turn: Promise<boolean> | undefined;
  let statuses: number[] = [];
  await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(1347373902)`);
    turn = processAppProviderOwner(owner, runner);
    await Promise.race([engineLeft, turn, Bun.sleep(15_000)]);
    statuses = await othersFindPlaces("between").catch(() => []);
  });
  expect(statuses).toEqual([200, 200]);
  await sync;
  expect(await turn).toBe(true);
  expect(await usableModels(owner, "app-between")).toEqual([]);
  await deleteAppProvider(principal, "market:between");
  await drain(plain);
}, 60_000);

check("a pause that waits for the person's turn keeps no engine from others", async () => {
  const sub = `hold-${crypto.randomUUID()}`;
  const app = fakeApp({ models: ["qwen3:1.7b"] });
  const { runner } = countingRunner();
  await putAppProvider(principal, "market:hold", body(app.url, [sub]));
  const owner = (await userOf(sub))!.id;
  let turn: Promise<boolean> | undefined;
  let pause: Promise<Response> | undefined;
  let statuses: number[] = [];
  await db.transaction(async tx => {
    // The turn has read the engine and waits to save.
    await tx.execute(sql`select pg_advisory_xact_lock(1347373902)`);
    await new Promise<void>(resolve => {
      turn = processAppProviderOwner(owner, { ...runner, sync: (owner, onRead, onSaved) => runner.sync(owner, () => { onRead(); resolve(); }, onSaved) });
      void turn.finally(resolve);
    });
    pause = Promise.resolve(appAs(owner)("/api/connections/providers?name=app-hold", "PATCH", { disabled: true }));
    await Bun.sleep(500);
    statuses = await othersFindPlaces("hold").catch(() => []);
  });
  expect(statuses).toEqual([200, 200]);
  expect(await turn).toBe(true);
  const paused = await pause!;
  expect(paused.status).toBe(200);
  expect(await paused.json()).toEqual({ ok: true, name: "app-hold", disabled: true });
  expect((await engineRows(owner)).find(row => row.name === "app-hold")).toMatchObject({ disabled: true });
  await deleteAppProvider(principal, "market:hold");
  await drain(runner);
}, 60_000);

check("a pass that finds a person's turn begun elsewhere does not keep the rebuild that turn needs", async () => {
  const sub = `elsewhere-${crypto.randomUUID()}`;
  const app = fakeApp({ models: ["qwen3:1.7b"] });
  const { runner: plain } = countingRunner();
  await putAppProvider(principal, "market:elsewhere", body(app.url, [sub]));
  const owner = (await userOf(sub))!.id;
  let go!: () => void;
  const gate = new Promise<void>(resolve => { go = resolve; });
  let inEngine!: () => void;
  const started = new Promise<void>(resolve => { inEngine = resolve; });
  // Test model is opened: its turn is in the engine when the pass begins.
  const turn = processAppProviderOwner(owner, { ...plain, run: (owner, action) => plain.run(owner, async engine => { inEngine(); await gate; return action(engine); }) });
  await started;
  const pass = runAppProviderQueue(plain);
  await Bun.sleep(500);
  const from = Date.now();
  go();
  expect(await turn).toBe(true);
  expect(await pass).toEqual({ failed: 0 });
  // A rebuild that waits for the pass waits 10 s.
  expect(Date.now() - from).toBeLessThan(9_000);
  expect(await usableModels(owner, "app-elsewhere")).toEqual(["qwen3:1.7b"]);
  await deleteAppProvider(principal, "market:elsewhere");
  await drain(plain);
}, 60_000);

check("one pass gives an app to several people with two catalog rebuilds at most", async () => {
  const subs = ["one", "two", "three", "four"].map(name => `pass-${name}-${crypto.randomUUID()}`);
  const app = fakeApp({ models: ["qwen3:1.7b"] });
  const { runs, runner } = countingRunner();
  await putAppProvider(principal, "market:pass", body(app.url, subs));
  const owners = await Promise.all(subs.map(async sub => (await userOf(sub))!.id));
  const generations = async () => (await db.select({ id: schema.catalogGenerations.id }).from(schema.catalogGenerations)).length;
  const before = await generations();
  expect(await runAppProviderQueue(runner)).toEqual({ failed: 0 });
  expect(runs.toSorted()).toEqual(owners.toSorted());
  for (const owner of owners) {
    expect(await usableModels(owner, "app-pass")).toEqual(["qwen3:1.7b"]);
    // Their turn ended after the rebuild: a model is picked for each.
    expect(await person(owner, "app-pass")).toMatchObject({ pick: "done", picked: "qwen3:1.7b", attempts: 0 });
  }
  expect(await generations() - before).toBeLessThanOrEqual(2);
  await deleteAppProvider(principal, "market:pass");
  await drain(runner);
}, 120_000);

check("a refusal is written down once with the engine's status and reason, and never with a key", async () => {
  const sub = `reason-${crypto.randomUUID()}`;
  const app = fakeApp({ models: ["qwen3:1.7b"], key: KEY });
  const { runner: plain } = countingRunner();
  let answer: Response | undefined;
  const runner: AppProviderRunner = { ...plain, run: (owner, action) => plain.run(owner, engine => action(new Proxy(engine, {
    get: (target, key) => {
      if (key === "management") return (path: string, init: RequestInit = {}) => answer && init.method === "POST" && path === "/api/providers"
        ? Promise.resolve(answer.clone()) : engine.management(path, init);
      const value = Reflect.get(target, key, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  }))) };
  const lines = () => logged.filter(line => line.includes("refused app-reason:"));
  const again = async () => {
    await db.update(schema.managedAppProviderPeople).set({ nextAttemptAt: new Date() }).where(eq(schema.managedAppProviderPeople.userId, owner));
    await runAppProviderQueue(runner);
  };
  answer = Response.json({ error: `Provider app-reason: "${KEY}" and\n "team \\"kitchen\\"" are not taken here` }, { status: 400 });
  await putAppProvider(principal, "market:reason", body(app.url, [sub], {}, { key: KEY, headers: { "X-Team": 'team "kitchen"' } }));
  const owner = (await userOf(sub))!.id;
  await runAppProviderQueue(runner);
  await again();
  expect(lines()).toEqual(['[pointer] A person\'s engine refused app-reason: 400 Provider app-reason: "(hidden)" and "(hidden)" are not taken here']);
  // Another cause is a new line.
  answer = new Response("busy", { status: 503 });
  await again();
  expect(lines().length).toBe(2);
  expect(lines()[1]).toEndWith("refused app-reason: 503 busy");
  // A pass over the person's other apps does not send this one, which waits: its cause is still the same.
  answer = undefined;
  await again();
  answer = new Response("busy", { status: 503 });
  await putAppProvider(principal, "market:reason", body(app.url, [sub], {}, { key: KEY + "-new" }));
  await runAppProviderQueue(runner);
  expect(lines().length).toBe(3);
  await putAppProvider(principal, "market:reason-other", body(app.url, [sub], {}, { key: KEY + "-new" }));
  const both = runner.run;
  await runAppProviderQueue({ ...runner, run: (owner, action) => { answer = undefined; return both(owner, action).finally(() => { answer = new Response("busy", { status: 503 }); }); } });
  await again();
  expect(lines().length).toBe(3);
  await deleteAppProvider(principal, "market:reason-other");
  // Once the engine took it, the same cause later is written again.
  answer = undefined;
  await again();
  expect(await person(owner, "app-reason")).toMatchObject({ attempts: 0 });
  answer = new Response("busy", { status: 503 });
  await putAppProvider(principal, "market:reason", body(app.url, [sub], { state: "stopped" }, { key: KEY }));
  await runAppProviderQueue(runner);
  expect(lines().length).toBe(4);
  answer = undefined;
  await deleteAppProvider(principal, "market:reason");
  await drain(plain);
}, 60_000);

check("a record with its own model list has nothing for the engine to read", async () => {
  const sub = `static-${crypto.randomUUID()}`;
  const app = fakeApp({ models: ["served-model"] });
  const { runner } = countingRunner();
  await putAppProvider(principal, "market:static", body(app.url, [sub], {}, { models: ["listed-model"] }));
  const owner = (await userOf(sub))!.id;
  await resyncAppProviderModels();
  await drain(runner);
  expect(await usableModels(owner, "app-static")).toEqual(["listed-model"]);
  expect(await person(owner, "app-static")).toMatchObject({ refreshModels: false, attempts: 0 });
  await deleteAppProvider(principal, "market:static");
  await drain(runner);
}, 60_000);

check("a started app is read until it answers, once per app, and never after the jobs stop", async () => {
  const sub = `watch-${crypto.randomUUID()}`;
  const app = fakeApp({ models: ["qwen3:1.7b"] });
  const quiet = fakeApp({ models: ["never-seen"] });
  /** How often an app is asked for its list in a while. */
  const readsIn = async (fake: typeof app, ms: number) => { const from = fake.state.keys.length; await Bun.sleep(ms); return fake.state.keys.length - from; };
  const people = async (owner: string) => {
    const until = Date.now() + 50_000;
    while (Date.now() < until && !(await usableModels(owner, "app-watch")).length) await Bun.sleep(250);
    return usableModels(owner, "app-watch");
  };
  let stop = startAppProviderJobs({ afterMs: [100, 200, 400], everyMs: 200, untilMs: 60_000 });
  try {
    await putAppProvider(principal, "market:watch", body(app.url, [sub]));
    const owner = (await userOf(sub))!.id;
    expect(await people(owner)).toEqual(["qwen3:1.7b"]);
    // It answered: no more reads.
    await Bun.sleep(500);
    await appProviderQueueIdle();
    expect(await readsIn(app, 800)).toBe(0);

    // Stopped and started, answering late: no resync and no other call, and its models are back.
    await putAppProvider(principal, "market:watch", body(app.url, [sub], { state: "stopped" }));
    app.state.down = true;
    await appProviderQueueIdle();
    await putAppProvider(principal, "market:watch", body(app.url, [sub]));
    await appProviderQueueIdle();
    await Bun.sleep(1_000);
    expect(await usableModels(owner, "app-watch")).toEqual([]);
    app.state.down = false;
    const answered = Date.now();
    expect(await people(owner)).toEqual(["qwen3:1.7b"]);
    // The engine was not told before the app answered, so its 30 s after a failed read never began.
    expect(Date.now() - answered).toBeLessThan(15_000);
    await appProviderQueueIdle();

    // Two PUTs make one watch; a stop ends it.
    quiet.state.down = true;
    await putAppProvider(principal, "market:quiet", body(quiet.url, []));
    await putAppProvider(principal, "market:quiet", body(quiet.url, []));
    await putAppProvider(principal, "market:quiet", body(quiet.url, [], { name: "Quiet" }));
    await Bun.sleep(500);
    const reads = await readsIn(quiet, 2_000);
    expect(reads).toBeGreaterThanOrEqual(7);
    expect(reads).toBeLessThanOrEqual(11);
    await putAppProvider(principal, "market:quiet", body(quiet.url, [], { state: "stopped" }));
    await Bun.sleep(100);
    expect(await readsIn(quiet, 1_000)).toBe(0);
    await putAppProvider(principal, "market:quiet", body(quiet.url, []));
    await Bun.sleep(300);
    expect(await readsIn(quiet, 1_000)).toBeGreaterThan(2);
    await deleteAppProvider(principal, "market:quiet");
    await Bun.sleep(100);
    expect(await readsIn(quiet, 1_000)).toBe(0);

    // A sync that finds none of a running app's models starts a watch of its own; the stop function ends that too.
    app.state.down = true;
    await restartEngines();
    expect((await appAs(owner)("/api/connections/sync", "POST", { reference: false })).status).toBe(200);
    const synced = Date.now();
    await Bun.sleep(500);
    expect(await readsIn(app, 1_000)).toBeGreaterThan(2);
    // This engine did ask too early. The person's turn waits until it asks again instead of failing meanwhile.
    app.state.down = false;
    const failures = () => logged.filter(line => line.includes("could not read the models of app-watch")).length;
    const failedBefore = failures();
    while (!(await usableModels(owner, "app-watch")).length && Date.now() - synced < 60_000) await Bun.sleep(250);
    expect(await usableModels(owner, "app-watch")).toEqual(["qwen3:1.7b"]);
    expect(Date.now() - synced).toBeLessThan(45_000);
    expect(failures()).toBe(failedBefore);
    await appProviderQueueIdle();
    app.state.down = true;
    await restartEngines();
    expect((await appAs(owner)("/api/connections/sync", "POST", { reference: false })).status).toBe(200);
    await Bun.sleep(500);
    expect(await readsIn(app, 1_000)).toBeGreaterThan(2);
    stop();
    await Bun.sleep(300);
    expect(await readsIn(app, 1_000)).toBe(0);

    // Pointer starts while the app still does: watched from its start, for as long as the schedule says.
    stop = startAppProviderJobs({ afterMs: [100], everyMs: 200, untilMs: 1_000 });
    expect(await readsIn(app, 1_000)).toBeGreaterThan(2);
    await Bun.sleep(400);
    expect(await readsIn(app, 1_000)).toBe(0);
  } finally {
    stop();
    await appProviderQueueIdle();
  }
  const { runner } = countingRunner();
  await deleteAppProvider(principal, "market:watch");
  await drain(runner);
}, 180_000);

check("a provider file adds each of its entries as a custom provider with its models, and saves back with the key only when asked", async () => {
  const owner = `file-owner-${Date.now()}`;
  await db.insert(schema.users).values({ id: owner, email: `${owner}@example.test`, name: "File owner", passwordHash: "fixture-not-a-hash", role: "user" });
  const keyed = fakeApp({ models: ["big-model", "small-model"], key: KEY });
  const open = fakeApp({ models: ["llama3"] });
  const parsed = parseProviderFile(`schema: youeye.ai-provider.v1
providers:
  - id: litellm
    name: LiteLLM at home
    base_url: ${keyed.url}
    key: ${KEY}
    headers:
      X-Team: kitchen
    models: [big-model, small-model]
    default_model: big-model
  - id: ollama
    base_url: ${open.url}
`);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
  const as = appAs(owner);
  // The dialog's first step: the server reads the file and shows what it adds, or each problem with its field.
  const preview = await (await as("/api/connections/provider-file/read", "POST", { text: `schema: youeye.ai-provider.v1
providers:
  - base_url: ${open.url}
    defualt_model: x
` })).json() as { ok: boolean; problems: Array<{ path: string }> };
  expect(preview).toMatchObject({ ok: false, problems: [{ path: "providers[0].defualt_model" }] });
  const read = await (await as("/api/connections/provider-file/read", "POST", { text: JSON.stringify({ schema: "youeye.ai-provider.v1",
    providers: parsed.file.providers.map(({ id, base_url, key, headers, models, default_model }) => ({ id, base_url, key, headers, models, default_model })) }) })).json() as {
    ok: boolean; providers: Array<{ hasKey: boolean; body: { name: string } }> };
  expect(read.ok).toBe(true);
  expect(read.providers.map(entry => [entry.body.name, entry.hasKey])).toEqual([["custom-litellm", true], ["custom-ollama", false]]);
  // What the dialog and the CLI do: each entry through the Custom route, then one sync.
  for (const entry of parsed.file.providers) {
    const response = await as("/api/connections/providers", "POST", toEngineProvider(entry));
    expect(response.status).toBe(200);
    await response.text();
  }
  expect((await as("/api/connections/sync", "POST", { reference: false })).status).toBe(200);
  expect((await engineRows(owner)).map(row => row.name)).toEqual(expect.arrayContaining(["custom-litellm", "custom-ollama"]));
  expect(await usableModels(owner, "custom-litellm")).toEqual(["big-model", "small-model"]);
  expect(await usableModels(owner, "custom-ollama")).toEqual(["llama3"]);

  // Save as a file: no key unless asked; with it, the key and headers the engine keeps.
  const without = await as("/api/connections/provider-file", "POST", { name: "custom-litellm" });
  expect(without.status).toBe(200);
  const saved = await without.json() as { file: string; filename: string };
  expect(saved.filename).toBe("litellm.yaml");
  expect(saved.file).not.toContain(KEY);
  expect(saved.file).not.toContain("key:");
  expect(saved.file).not.toContain("kitchen");
  const back = parseProviderFile(saved.file);
  if (!back.ok) throw new Error(JSON.stringify(back.problems));
  expect(toEngineProvider(back.file.providers[0]!).provider).toMatchObject({
    adapter: "openai-chat", baseUrl: keyed.url, models: ["big-model", "small-model"], defaultModel: "big-model", allowPrivateNetwork: true });
  const withKey = await (await as("/api/connections/provider-file", "POST", { name: "custom-litellm", withKey: true })).json() as { file: string };
  const keyedBack = parseProviderFile(withKey.file);
  if (!keyedBack.ok) throw new Error(JSON.stringify(keyedBack.problems));
  expect(keyedBack.file.providers[0]).toMatchObject({ key: KEY, headers: { "X-Team": "kitchen" } });
  // An endpoint with header values and no key: the list says so (the screen offers the tick for them), and its header
  // values are in the file only when asked for.
  const gateway = parseProviderFile(`schema: youeye.ai-provider.v1
providers:
  - id: gateway
    base_url: ${open.url}
    headers:
      X-Team: garden
`);
  if (!gateway.ok) throw new Error(JSON.stringify(gateway.problems));
  const headerOnly = await as("/api/connections/providers", "POST", toEngineProvider(gateway.file.providers[0]!));
  expect(headerOnly.status).toBe(200);
  await headerOnly.text();
  const listed = await (await as("/api/connections/providers", "GET")).json() as Array<{ name: string; hasApiKey?: boolean; hasHeaders?: boolean }>;
  expect(listed.find(row => row.name === "custom-gateway")).toMatchObject({ hasApiKey: false, hasHeaders: true });
  const headerless = await (await as("/api/connections/provider-file", "POST", { name: "custom-gateway" })).json() as { file: string };
  expect(headerless.file).not.toContain("garden");
  const withHeaders = parseProviderFile((await (await as("/api/connections/provider-file", "POST", { name: "custom-gateway", withKey: true })).json() as { file: string }).file);
  if (!withHeaders.ok) throw new Error(JSON.stringify(withHeaders.problems));
  expect(withHeaders.file.providers[0]!.headers).toEqual({ "X-Team": "garden" });
  expect(withHeaders.file.providers[0]!.key).toBeUndefined();
  const removed = await as("/api/connections/providers?name=custom-gateway", "DELETE");
  expect(removed.status).toBe(200);
  await removed.text();

  // Replace from a file without a key: the saved key stays, and its headers (a file saved without its key has none);
  // the address and models come from the file.
  const keyless = toEngineProvider({ ...back.file.providers[0]!, models: ["big-model"], default_model: "big-model" });
  const replaced = await as("/api/connections/providers", "POST", replacingProviderBody(keyless));
  expect(replaced.status).toBe(200);
  await replaced.text();
  const afterReplace = parseProviderFile((await (await as("/api/connections/provider-file", "POST", { name: "custom-litellm", withKey: true })).json() as { file: string }).file);
  if (!afterReplace.ok) throw new Error(JSON.stringify(afterReplace.problems));
  expect(afterReplace.file.providers[0]).toMatchObject({ key: KEY, models: ["big-model"] });
  expect(afterReplace.file.providers[0]!.headers).toEqual({ "X-Team": "kitchen" });
  expect((await as("/api/connections/sync", "POST", { reference: false })).status).toBe(200);
  expect(await usableModels(owner, "custom-litellm")).toEqual(["big-model"]);
  // keepKey on a name nobody saved adds it as it is, without a key.
  const fresh = await as("/api/connections/providers", "POST", { ...toEngineProvider({ ...back.file.providers[0]!, id: "fresh", name: "fresh" }), name: "custom-fresh", keepKey: true });
  expect(fresh.status).toBe(200);
  await fresh.text();
  expect((await engineRows(owner)).find(row => row.name === "custom-fresh")).toMatchObject({ hasApiKey: false });
  // The flag never reaches the engine as a field of its own, and a body with a key keeps that key.
  expect(replacingProviderBody(toEngineProvider(parsed.file.providers[0]!))).not.toHaveProperty("keepKey");

  // Only an endpoint the person added is a file; an app's provider and an unknown name are not.
  // An answer that is not read keeps the person's engine slot.
  const refusedWith = async (file: object) => { const response = await as("/api/connections/provider-file", "POST", file); await response.text(); return response.status; };
  expect(await refusedWith({ name: "app-ollama" })).toBe(409);
  expect(await refusedWith({ name: "nothing-here" })).toBe(404);
  expect(await refusedWith({ name: "custom-litellm", withKey: "yes" })).toBe(400);
  // The legacy adders are gone.
  expect((await as("/api/providers/from-manifest", "POST", { manifestId: "openai", apiKey: "x" })).status).toBe(404);
  expect((await as("/api/providers/import", "POST", { yaml: "id: x" })).status).toBe(404);
  expect(logged.join("\n")).not.toContain(KEY);
}, 300_000);
