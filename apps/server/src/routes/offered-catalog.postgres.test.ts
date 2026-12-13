import { afterAll, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { createStandaloneApp } from "../app";
import { db, schema } from "../db";
import { signJwt } from "../middleware/auth";
import { enginePool } from "../services/engine";
import { drainUsageWrites } from "../services/usage-telemetry";

const enabled = process.env.POINTER_ENGINE_POSTGRES_TEST === "1";
if (enabled && !new URL(process.env.DATABASE_URL!).pathname.endsWith("/pointer_engine_test"))
  throw new Error("Engine PostgreSQL acceptance requires its disposable test database");
const check = enabled ? test : test.skip;
let upstream: ReturnType<typeof Bun.serve> | undefined;
afterAll(async () => { if (!enabled) return; await drainUsageWrites(); await enginePool.stop(); await upstream?.stop(true); });

check("models appear only once their provider is added, and go when it is removed; a group keeps its entry", async () => {
  const owner = `offered-catalog-${Date.now()}`;
  await db.insert(schema.users).values({ id: owner, kind: "local", email: `${owner}@example.test`,
    name: "Catalog fixture", passwordHash: "fixture-not-used-for-login", role: "user" }).onConflictDoNothing();
  const token = await signJwt({ id: owner, email: `${owner}@example.test`, name: "Catalog fixture", role: "user" });
  const app = createStandaloneApp();
  const call = (path: string, method = "GET", body?: object, credential = token) => app.request(path, {
    method, headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(path === "/api/connections/sync" ? { ...body, reference: false } : body) } : {}),
  });
  const json = async (response: Response, expected: number) => {
    const payload = await response.json() as any;
    if (response.status !== expected) throw new Error(`Expected ${expected}, received ${response.status}: ${JSON.stringify(payload)}`);
    return payload;
  };
  // A stand-in for the OpenAI API that lists two chat models.
  upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request => new URL(request.url).pathname === "/v1/models"
    ? Response.json({ data: [{ id: "gpt-5.5" }, { id: "gpt-5.5-mini" }] }) : new Response("not served", { status: 404 }) });
  // Models the owner can use: those of active connections (a removed one is turned off and keeps its identities).
  const accountModels = async () => (await db.select({ id: schema.providerAccountModels.id }).from(schema.providerAccountModels)
    .innerJoin(schema.providerAccounts, eq(schema.providerAccounts.id, schema.providerAccountModels.providerAccountId))
    .where(and(eq(schema.providerAccounts.userId, owner), eq(schema.providerAccounts.status, "active")))).length;
  // Without the reference catalog (left out here) an owner with no models has no catalog generation yet: nothing is available.
  const available = async () => {
    const response = await call("/api/catalog?availability=available&pageSize=100");
    if (response.status === 503 && (await response.clone().json() as any).error?.code === "catalog_unavailable") return [];
    return (await json(response, 200)).items as any[];
  };

  // A fresh owner: the engine's built-in providers are there, but nothing the owner added, so no models at all.
  const fresh = await json(await call("/api/connections/sync", "POST", {}), 200);
  expect(fresh.models).toBe(0);
  expect(await accountModels()).toBe(0);
  expect(await available()).toEqual([]);
  // Pointer's lists show only offered providers: no ChatGPT row, no sign-in Pointer does not offer.
  expect((await json(await call("/api/connections/providers"), 200) as any[]).map(row => row.name)).not.toContain("openai");
  const signIns = (await json(await call("/api/connections/oauth/providers"), 200)).providers as string[];
  expect(signIns.every(id => id === "orcarouter-oauth")).toBe(true);
  // Qwen Cloud is offered at its pay-as-you-go address only, not its token plan's (the engine's default).
  const qwen = ((await json(await call("/api/connections/provider-presets"), 200)).providers as any[]).find(row => row.id === "qwen-cloud");
  expect(qwen.baseUrl).toBe("https://dashscope.aliyuncs.com/compatible-mode/v1");
  expect(qwen.baseUrlChoices.map((choice: any) => choice.id)).not.toContain("token-plan");
  const group = await json(await call("/api/groups", "POST", { name: "Catalog group" }), 201);
  const instance = await json(await call("/api/instances", "POST", { name: "Catalog app", modelGroupId: group.id }), 201);
  const key = await json(await call("/api/keys", "POST", { instanceId: instance.id }), 201);
  expect((await json(await call("/v1/models", "GET", undefined, key.key), 200)).data).toEqual([]);

  // An unoffered provider is refused, a Custom endpoint name is not.
  expect((await call("/api/connections/providers", "POST", { name: "zai", provider: { apiKey: "fixture-coding-plan-key" } })).status).toBe(403);
  expect((await call("/api/connections/oauth/login", "POST", { provider: "anthropic" })).status).toBe(403);

  // The OpenAI API key brings its models.
  await json(await call("/api/connections/providers", "POST", { name: "openai-apikey",
    provider: { adapter: "openai-responses", baseUrl: `http://127.0.0.1:${upstream.port}/v1`, apiKey: "fixture-openai-key", allowPrivateNetwork: true } }), 200);
  const synced = await json(await call("/api/connections/sync", "POST", {}), 200);
  expect(synced.models).toBeGreaterThanOrEqual(2);
  expect(await accountModels()).toBeGreaterThanOrEqual(2);
  const [account] = await db.select().from(schema.providerAccounts).where(and(eq(schema.providerAccounts.userId, owner), eq(schema.providerAccounts.engineProvider, "openai-apikey")));
  const [model] = await db.select().from(schema.providerModels).where(and(eq(schema.providerModels.providerId, account!.providerId), eq(schema.providerModels.providerModelId, "gpt-5.5")));
  expect((await available()).some(item => item.id === model!.catalogEntityId)).toBe(true);
  await json(await call(`/api/groups/${group.id}/entries`, "POST", {
    catalogEntityId: model!.catalogEntityId, providerModelKey: model!.id, providerAccountId: account!.id, alias: "Everyday model",
  }), 201);
  expect((await json(await call("/v1/models", "GET", undefined, key.key), 200)).data.map((row: any) => row.id)).toContain("Everyday model");

  // Removing the key takes its models away; the group keeps its entry for when a key comes back.
  await json(await call("/api/connections/providers?name=openai-apikey", "DELETE"), 200);
  await json(await call("/api/connections/sync", "POST", {}), 200);
  expect(await accountModels()).toBe(0);
  expect(await available()).toEqual([]);
  expect((await json(await call("/v1/models", "GET", undefined, key.key), 200)).data).toEqual([]);
  expect(await db.select().from(schema.modelGroupEntries).where(eq(schema.modelGroupEntries.groupId, group.id))).toHaveLength(1);

  // A Custom endpoint on the home network needs no key: its models come at the next sync.
  await json(await call("/api/connections/providers", "POST", { name: "home-lab",
    provider: { adapter: "openai-chat", baseUrl: `http://127.0.0.1:${upstream.port}/v1`, allowPrivateNetwork: true } }), 200);
  await json(await call("/api/connections/sync", "POST", {}), 200);
  expect(await accountModels()).toBeGreaterThanOrEqual(2);
  expect((await json(await call("/api/connections/models"), 200) as any[]).every(row => row.provider === "home-lab")).toBe(true);
}, 120000);
