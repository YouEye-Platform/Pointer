import { afterAll, expect, spyOn, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { createStandaloneApp } from "../app";
import { db, schema } from "../db";
import { signJwt } from "../middleware/auth";
import { enginePool } from "./engine";
import { syncEngineCatalog } from "./engine-catalog";
import { refreshModelTypes } from "./model-types";
import * as providerModels from "./provider-models";
import { refreshProviderLists } from "./provider-lists";
import { reworkStoredKinds } from "./stored-kinds";

const enabled = process.env.POINTER_ENGINE_POSTGRES_TEST === "1";
if (enabled && !new URL(process.env.DATABASE_URL!).pathname.endsWith("/pointer_engine_test"))
  throw new Error("Engine PostgreSQL acceptance requires its disposable test database");
const check = enabled ? test : test.skip;
let upstream: ReturnType<typeof Bun.serve> | undefined;
afterAll(async () => { if (!enabled) return; await enginePool.stop(); await upstream?.stop(true); });

check("models of every kind come from the provider's own list; a correction holds; an unchanged list starts no engine", async () => {
  const owner = `lists-fixture-${Date.now()}`;
  await db.insert(schema.users).values({ id: owner, kind: "local", email: `${owner}@example.test`, name: "Lists fixture", passwordHash: "fixture-not-used-for-login", role: "user" });
  const token = await signJwt({ id: owner, email: `${owner}@example.test`, name: "Lists fixture", role: "user" });
  let models = ["writer-7b", "gpt-image-1", "whisper-1", "text-embedding-3-small", "gpt-realtime", "omni-moderation-latest"];
  let up = true;
  upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    if (!up) return new Response("", { status: 503 });
    return new URL(request.url).pathname === "/v1/models" ? Response.json({ data: models.map(id => ({ id, object: "model" })) }) : new Response("", { status: 404 });
  } });
  const app = createStandaloneApp();
  const call = async (path: string, method = "GET", body?: object, status = 200) => {
    const response = await app.request(path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const value = await response.json() as any;
    if (response.status !== status) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(value)}`);
    return value;
  };
  await call("/api/connections/providers", "POST", { name: "home", setDefault: true,
    provider: { adapter: "openai-chat", baseUrl: `http://127.0.0.1:${upstream.port}/v1`, apiKey: "fixture-key", allowPrivateNetwork: true } });
  await syncEngineCatalog(owner, false);
  const [account] = await db.select().from(schema.providerAccounts).where(and(eq(schema.providerAccounts.userId, owner), eq(schema.providerAccounts.engineProvider, "home")));
  const stored = async () => {
    const detail = await call(`/api/provider-accounts/${account!.id}`);
    return Object.fromEntries(detail.models.map((row: any) => [row.rawModelId, row.kinds.join("+")]));
  };
  const all = { "writer-7b": "chat", "gpt-image-1": "image", "whisper-1": "speech", "text-embedding-3-small": "embedding" };
  // Nobody typed an id. Live voice has no route; what only chats is the engine's to list.
  expect(await stored()).toMatchObject(all);
  expect(await stored()).not.toHaveProperty("gpt-realtime");
  // They are in the catalogue, so a group can take them.
  const catalog = await call(`/api/catalog?availability=available&pageSize=100&kind=embedding`);
  const embedding = catalog.items.find((item: any) => item.providers.some((row: any) => row.rawModelId === "text-embedding-3-small"));
  const group = await call("/api/groups", "POST", { name: "Lists group" }, 201);
  await call(`/api/groups/${group.id}/entries`, "POST", { catalogEntityId: embedding.id, providerModelKey: embedding.providers[0].providerModelKey, providerAccountId: account!.id }, 201);

  // A correction survives a sync and a restart, and can be taken back.
  const detail = await call(`/api/provider-accounts/${account!.id}`);
  const key = detail.models.find((row: any) => row.rawModelId === "writer-7b").providerModelKey;
  const correct = (kinds: string[] | null, status = 200) => call(`/api/provider-accounts/${account!.id}/model-kinds`, "PUT", { providerModelKey: key, kinds }, status);
  expect(await correct(["rerank", "chat"])).toEqual({ kinds: ["rerank", "chat"], corrected: true });
  await correct(["smell"], 400);
  await call(`/api/provider-accounts/${account!.id}/model-kinds`, "PUT", { providerModelKey: "pm_other", kinds: ["chat"] }, 404);
  await syncEngineCatalog(owner, false);
  expect((await stored())["writer-7b"]).toBe("rerank+chat");
  const again = async () => { await db.delete(schema.systemSettings).where(eq(schema.systemSettings.key, "model_kinds_revision")); return reworkStoredKinds(); };
  await again();
  expect((await stored())["writer-7b"]).toBe("rerank+chat");
  expect(await correct(null)).toEqual({ kinds: ["chat"], corrected: false });

  // The hourly round: the same list wakes nobody, a new model does, and what is not answered changes nothing.
  const engines = spyOn(enginePool, "run");
  const round = () => refreshProviderLists((person, changed) => syncEngineCatalog(person, false, undefined, undefined, changed));
  expect((await round()).changed).toBe(0);
  expect(engines).not.toHaveBeenCalled();
  up = false;
  expect((await round()).changed).toBe(0);
  expect(engines).not.toHaveBeenCalled();
  await syncEngineCatalog(owner, false);
  expect(await stored()).toMatchObject(all);
  up = true;
  models = [...models.filter(id => id !== "whisper-1"), "jina-reranker-v1-tiny-en", "novelist-13b"];
  expect((await round()).changed).toBe(1);
  expect(engines).toHaveBeenCalled();
  engines.mockRestore();
  expect(await stored()).toMatchObject({ "jina-reranker-v1-tiny-en": "rerank", "novelist-13b": "chat", "gpt-image-1": "image" });
  expect(await stored()).not.toHaveProperty("whisper-1");
  expect((await round()).changed).toBe(0);

  // Rows as an older release left them get their kinds once, in the database.
  const [row] = await db.select().from(schema.providerModels).where(and(eq(schema.providerModels.providerId, account!.providerId), eq(schema.providerModels.providerModelId, "text-embedding-3-small")));
  const old = { engineSelector: "home/text-embedding-3-small", kind: "chat" };
  await db.update(schema.providerModels).set({ rawMetadata: old }).where(eq(schema.providerModels.id, row!.id));
  await db.update(schema.providerAccountModels).set({ rawMetadata: old }).where(eq(schema.providerAccountModels.providerModelId, row!.id));
  expect(await again()).toBe(1);
  expect((await stored())["text-embedding-3-small"]).toBe("embedding");
  expect(await reworkStoredKinds()).toBe(0);

  // models.dev's types: read once, asked again only for a change, and used for what is stored.
  const answers = [Response.json({ p: { models: { "writer-7b": { type: "decision" } } } }, { headers: { etag: "one" } }), new Response(null, { status: 304 })];
  const asked: (string | null)[] = [];
  const read = (age: number) => refreshModelTypes(age, async (_url, init) => { asked.push(new Headers(init.headers).get("if-none-match")); return answers.shift()!; });
  expect(await read(0)).toBe(true);
  expect(await read(60_000)).toBe(false);
  expect(await read(-1)).toBe(false);
  expect(asked).toEqual([null, "one"]);
  await reworkStoredKinds();
  expect((await stored())["writer-7b"]).toBe("decision");
}, 120_000);

check("a connection whose key was deleted wakes the engine for a changed list once, not every round", async () => {
  const owner = `keyless-fixture-${Date.now()}`;
  await db.insert(schema.users).values({ id: owner, kind: "local", email: `${owner}@example.test`, name: "Keyless fixture", passwordHash: "fixture-not-used-for-login", role: "user" });
  const token = await signJwt({ id: owner, email: `${owner}@example.test`, name: "Keyless fixture", role: "user" });
  const app = createStandaloneApp();
  let models = ["maker/writer"];
  // This provider shows its list to anyone, with or without a key.
  const lists = spyOn(providerModels, "readProviderModels").mockImplementation(async () => models.map(id => ({ id })));
  const save = async (apiKey: string) => {
    const response = await app.request("/api/connections/providers", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "openrouter", provider: { adapter: "openai-chat", baseUrl: "https://openrouter.ai/api/v1", ...(apiKey ? { apiKey } : {}) } }) });
    if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
  };
  const engines = spyOn(enginePool, "run");
  try {
    await save("fixture-key");
    await syncEngineCatalog(owner, false);
    await save("");
    await syncEngineCatalog(owner, false);
    const [account] = await db.select().from(schema.providerAccounts).where(and(eq(schema.providerAccounts.userId, owner), eq(schema.providerAccounts.engineProvider, "openrouter")));
    expect(account!.status).toBe("active");
    models = [...models, "maker/novelist"];
    const synced: string[] = [];
    const round = () => refreshProviderLists(async (person, changed) => { if (person === owner) synced.push(...changed); return syncEngineCatalog(person, false, undefined, undefined, changed); });
    for (let n = 0; n < 3; n++) await round();
    expect(synced).toEqual(["openrouter"]);
    engines.mockClear();
    await round();
    expect(engines).not.toHaveBeenCalled();
    // Without a key it still offers nothing.
    expect(await db.select().from(schema.providerAccountModels).where(eq(schema.providerAccountModels.providerAccountId, account!.id))).toEqual([]);
  } finally { engines.mockRestore(); lists.mockRestore(); }
}, 120_000);

/** A person with one server of their own, "home": what Pointer reads of its list is `box.models`; the engine asks the server itself. */
async function homeServer(prefix: string, box: { models: string[]; busy?: boolean }) {
  const owner = `${prefix}-fixture-${Date.now()}`;
  await db.insert(schema.users).values({ id: owner, kind: "local", email: `${owner}@example.test`, name: prefix, passwordHash: "fixture-not-used-for-login", role: "user" });
  const token = await signJwt({ id: owner, email: `${owner}@example.test`, name: prefix, role: "user" });
  const list = () => box.models.map(id => ({ id, object: "model" }));
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request => box.busy ? new Response("", { status: 429 })
    : new URL(request.url).pathname === "/v1/models" ? Response.json({ data: list() }) : new Response("", { status: 404 }) });
  const lists = spyOn(providerModels, "readProviderModels").mockImplementation(async connection => connection.baseUrl.includes(`:${server.port}`) ? list() : undefined);
  const made = await createStandaloneApp().request("/api/connections/providers", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ name: "home", setDefault: true, provider: { adapter: "openai-chat", baseUrl: `http://127.0.0.1:${server.port}/v1`, apiKey: "fixture-key", allowPrivateNetwork: true } }) });
  const answer = await made.text();
  if (!made.ok) throw new Error(`${made.status} ${answer}`);
  await syncEngineCatalog(owner, false);
  const [account] = await db.select().from(schema.providerAccounts).where(and(eq(schema.providerAccounts.userId, owner), eq(schema.providerAccounts.engineProvider, "home")));
  return {
    owner, account: account!,
    /** What the person can use now: each model with its main kind. */
    offered: async () => Object.fromEntries((await db.select({ id: schema.providerModels.providerModelId, raw: schema.providerAccountModels.rawMetadata }).from(schema.providerAccountModels)
      .innerJoin(schema.providerModels, eq(schema.providerModels.id, schema.providerAccountModels.providerModelId))
      .where(eq(schema.providerAccountModels.providerAccountId, account!.id))).map(row => [row.id, (row.raw as { kind?: string }).kind])),
    /** One hourly round; how many times it took this person's list. */
    round: async () => {
      let taken = 0;
      await refreshProviderLists((person, changed) => { if (person === owner) taken++; return syncEngineCatalog(person, false, undefined, undefined, changed); });
      return taken;
    },
    end: async () => { lists.mockRestore(); await server.stop(true); },
  };
}

check("an older release ran in between: the next start and one round bring back what it wrote as chat and what it left out", async () => {
  for (const models of [["teller-7b", "text-embedding-3-small", "gpt-image-1"], ["gpt-image-1"]]) {
    const home = await homeServer("back", { models });
    try {
      const before = await home.offered();
      expect(before).toMatchObject({ "gpt-image-1": "image" });
      await reworkStoredKinds();
      expect(await home.round()).toBe(0);
      // What its sync leaves: every model it offers as a chat model, the one it does not know gone, the account written.
      for (const id of models) {
        const [row] = await db.select().from(schema.providerModels).where(and(eq(schema.providerModels.providerId, home.account.providerId), eq(schema.providerModels.providerModelId, id)));
        if (id === "gpt-image-1") { await db.delete(schema.providerAccountModels).where(and(eq(schema.providerAccountModels.providerAccountId, home.account.id), eq(schema.providerAccountModels.providerModelId, row!.id))); continue; }
        const rawMetadata = { engineSelector: `home/${id}`, kind: "chat" };
        await db.update(schema.providerModels).set({ rawMetadata }).where(eq(schema.providerModels.id, row!.id));
        await db.update(schema.providerAccountModels).set({ rawMetadata }).where(eq(schema.providerAccountModels.providerModelId, row!.id));
      }
      // Live voice as well, which has no route here.
      await db.insert(schema.providerModels).values({ id: `pm_live_${home.owner}`, providerId: home.account.providerId, modelId: "home/gpt-realtime", providerModelId: "gpt-realtime",
        displayName: "gpt-realtime", rawMetadata: { engineSelector: "home/gpt-realtime", kind: "chat" } });
      await db.update(schema.providerAccounts).set({ updatedAt: new Date() }).where(eq(schema.providerAccounts.id, home.account.id));
      await reworkStoredKinds();
      expect(await home.round()).toBe(1);
      expect(await home.offered()).toEqual(before);
      // Once: the next start and the next round find nothing.
      expect(await reworkStoredKinds()).toBe(0);
      expect(await home.round()).toBe(0);
    } finally { await home.end(); }
  }
}, 120_000);

check("a chat model that a sync saw but the engine had not read yet comes with the next round", async () => {
  const box = { models: ["teller-7b"], busy: false };
  const home = await homeServer("late", box);
  try {
    // Added, and Models opened at once: the engine still answers with the list it read a moment ago.
    box.models = [...box.models, "teller-13b"];
    await syncEngineCatalog(home.owner, false);
    expect(await home.round()).toBe(1);
    expect(await home.offered()).toEqual({ "teller-7b": "chat", "teller-13b": "chat" });
    expect(await home.round()).toBe(0);
    // The provider refuses the engine's read in one round: the change is not forgotten.
    box.models = [...box.models, "poet-3b"];
    box.busy = true;
    expect(await home.round()).toBe(1);
    expect(await home.offered()).not.toHaveProperty("poet-3b");
    box.busy = false;
    // The engine waits half a minute after a refusal; every round until then keeps trying.
    for (let n = 0; n < 20 && !("poet-3b" in await home.offered()); n++) { await Bun.sleep(2_000); expect(await home.round()).toBe(1); }
    expect(await home.offered()).toHaveProperty("poet-3b");
    const engines = spyOn(enginePool, "run");
    expect(await home.round()).toBe(0);
    expect(engines).not.toHaveBeenCalled();
    engines.mockRestore();
  } finally { await home.end(); }
}, 120_000);
