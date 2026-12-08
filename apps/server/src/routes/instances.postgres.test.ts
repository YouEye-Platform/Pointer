import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db";
import { signJwt } from "../middleware/auth";
import { assertCatalogPostgresTestDatabase } from "../services/catalog-postgres-test-safety";
import instanceRoutes from "./instances";

const enabled = process.env.CATALOG_POSTGRES_TEST === "1";
const prefix = "instance-account-test";
const endpointProviderId = `${prefix}-endpoint`;
const otherProviderId = `${prefix}-other`;
const userAId = `${prefix}-user-a`;
const userBId = `${prefix}-user-b`;
const instanceId = `${prefix}-instance`;
const homeAccountId = `${prefix}-home`;
const unnamedAccountId = `${prefix}-unnamed`;
const offAccountId = `${prefix}-off`;
const otherProviderAccountId = `${prefix}-other-provider`;
const strangerAccountId = `${prefix}-stranger`;
let tokenA = "";

async function request(path: string, init: RequestInit = {}) {
  return instanceRoutes.request(`http://pointer.test${path}`, {
    ...init,
    headers: { authorization: `Bearer ${tokenA}`, "content-type": "application/json" },
  });
}

function addModel(modelId: string, providerId: string, providerAccountId?: unknown) {
  return request(`/${instanceId}/models`, {
    method: "POST",
    body: JSON.stringify({ modelId, providerId, ...(providerAccountId === undefined ? {} : { providerAccountId }), source: "custom" }),
  });
}

function addProviderModels(models: string[], providerId: string, providerAccountId?: string) {
  return request(`/${instanceId}/provider-models`, {
    method: "POST",
    body: JSON.stringify({ providerId, ...(providerAccountId ? { providerAccountId } : {}), models }),
  });
}

function removeProviderModels(body: Record<string, unknown>) {
  return request(`/${instanceId}/provider-models`, { method: "DELETE", body: JSON.stringify(body) });
}

async function storedRoutes(modelId: string) {
  return (await db.select({ providerAccountId: schema.instanceModels.providerAccountId, source: schema.instanceModels.source })
    .from(schema.instanceModels)
    .where(and(eq(schema.instanceModels.instanceId, instanceId), eq(schema.instanceModels.modelId, modelId))))
    .map((row) => `${row.providerAccountId ?? "-"}:${row.source}`).sort();
}

async function cleanup() {
  await db.delete(schema.users).where(inArray(schema.users.id, [userAId, userBId]));
  await db.delete(schema.providers).where(inArray(schema.providers.id, [endpointProviderId, otherProviderId]));
}

describe.skipIf(!enabled)("instance models served through an account, PostgreSQL integration", () => {
  beforeAll(async () => {
    assertCatalogPostgresTestDatabase();
    await cleanup();
    await db.insert(schema.providers).values([
      { id: endpointProviderId, name: "Instance Test Endpoint", type: "openai-compatible", baseUrl: "https://endpoint.example.test/v1" },
      { id: otherProviderId, name: "Instance Test Other", type: "openai-compatible", baseUrl: "https://other.example.test/v1" },
    ]);
    await db.insert(schema.users).values([
      { id: userAId, email: "instance-account-a@example.test", name: "Instance User A", passwordHash: "not-used", role: "user" },
      { id: userBId, email: "instance-account-b@example.test", name: "Instance User B", passwordHash: "not-used", role: "user" },
    ]);
    await db.insert(schema.providerAccounts).values([
      { id: homeAccountId, userId: userAId, providerId: endpointProviderId, nickname: "Home GPU" },
      { id: unnamedAccountId, userId: userAId, providerId: endpointProviderId },
      { id: offAccountId, userId: userAId, providerId: endpointProviderId, nickname: "Old box", status: "disabled" },
      { id: otherProviderAccountId, userId: userAId, providerId: otherProviderId, nickname: "Other kind" },
      { id: strangerAccountId, userId: userBId, providerId: endpointProviderId, nickname: "Someone else's" },
    ]);
    await db.insert(schema.instances).values({ id: instanceId, userId: userAId, name: "Notes" });
    tokenA = await signJwt({ id: userAId, email: "instance-account-a@example.test", name: "Instance User A", role: "user" });
  });

  afterAll(async () => {
    if (!enabled) return;
    await cleanup();
  });

  test("a model is added only through the caller's own active account of that provider", async () => {
    for (const [accountId, providerId] of [
      [strangerAccountId, endpointProviderId],
      [offAccountId, endpointProviderId],
      [otherProviderAccountId, endpointProviderId],
      [homeAccountId, otherProviderId],
      ["no-such-account", endpointProviderId],
    ] as const) {
      const refused = await addModel("refused-model", providerId, accountId);
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ code: "provider_account_unavailable" });
    }
    for (const notAnId of ["", 42]) expect((await addModel("refused-model", endpointProviderId, notAnId)).status).toBe(400);

    const refusedBatch = await addProviderModels(["refused-batch"], endpointProviderId, strangerAccountId);
    expect(refusedBatch.status).toBe(400);
    expect(await refusedBatch.json()).toMatchObject({ code: "provider_account_unavailable" });
    expect((await addProviderModels(["refused-batch"], otherProviderId, homeAccountId)).status).toBe(400);

    const stored = await db.select({ modelId: schema.instanceModels.modelId }).from(schema.instanceModels)
      .where(eq(schema.instanceModels.instanceId, instanceId));
    expect(stored).toEqual([]);

    expect((await addModel("qwen3-32b", endpointProviderId, homeAccountId)).status).toBe(201);
    expect((await addProviderModels(["llama-4"], endpointProviderId, unnamedAccountId)).status).toBe(200);
    expect((await addModel("plain-model", otherProviderId)).status).toBe(201);
    expect((await addModel("null-account-model", otherProviderId, null)).status).toBe(201);
  });

  test("the instance names a model served through an account by that account", async () => {
    const response = await request(`/${instanceId}`);
    expect(response.status).toBe(200);
    const detail = await response.json() as { models: Array<{ modelId: string; providerAccountId: string | null; providerName: string | null; providerAccountName: string | null }> };
    const byModel = Object.fromEntries(detail.models.map((row) => [row.modelId, row]));
    expect(byModel["qwen3-32b"]).toMatchObject({ providerAccountId: homeAccountId, providerName: "Instance Test Endpoint", providerAccountName: "Home GPU" });
    // Without a nickname, the same name the accounts list gives it.
    expect(byModel["llama-4"]).toMatchObject({ providerAccountId: unnamedAccountId, providerAccountName: `Instance Test Endpoint · ${unnamedAccountId.slice(-6)}` });
    expect(byModel["plain-model"]).toMatchObject({ providerAccountId: null, providerName: "Instance Test Other", providerAccountName: null });
  });

  test("the same model is added once from each custom endpoint, and a second add from one of them is refused", async () => {
    expect((await addModel("fixture-coder", endpointProviderId, homeAccountId)).status).toBe(201);
    expect((await addModel("fixture-coder", endpointProviderId, unnamedAccountId)).status).toBe(201);
    const again = await addModel("fixture-coder", endpointProviderId, homeAccountId);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "This model is already added from this account", code: "instance_model_exists" });
    expect(await storedRoutes("fixture-coder")).toEqual([`${homeAccountId}:custom`, `${unnamedAccountId}:custom`].sort());

    // Without an account a provider still has the model once.
    expect((await addModel("plain-twice", otherProviderId)).status).toBe(201);
    const plainAgain = await addModel("plain-twice", otherProviderId, null);
    expect(plainAgain.status).toBe(409);
    expect(await plainAgain.json()).toEqual({ error: "This model is already added from this provider", code: "instance_model_exists" });

    // A refused default does not take the default from the model already there.
    const [defaulted] = await db.update(schema.instanceModels).set({ isDefault: true })
      .where(and(eq(schema.instanceModels.instanceId, instanceId), eq(schema.instanceModels.modelId, "fixture-coder"),
        eq(schema.instanceModels.providerAccountId, homeAccountId))).returning({ id: schema.instanceModels.id });
    const refusedDefault = await request(`/${instanceId}/models`, {
      method: "POST",
      body: JSON.stringify({ modelId: "fixture-coder", providerId: endpointProviderId, providerAccountId: homeAccountId, isDefault: true }),
    });
    expect(refusedDefault.status).toBe(409);
    const [still] = await db.select({ isDefault: schema.instanceModels.isDefault }).from(schema.instanceModels)
      .where(eq(schema.instanceModels.id, defaulted!.id));
    expect(still?.isDefault).toBe(true);
  });

  test("every model of the instance keeps a name of its own, so the instance keeps routing", async () => {
    // fixture-coder is in no catalogue, so its name is the id's own ("Fixture Coder") on any test database.
    // The second copy was named after its account; the first keeps the model's own name.
    const aliases = Object.fromEntries((await db.select({ providerAccountId: schema.instanceModels.providerAccountId, alias: schema.instanceModels.alias })
      .from(schema.instanceModels).where(and(eq(schema.instanceModels.instanceId, instanceId), eq(schema.instanceModels.modelId, "fixture-coder"))))
      .map((row) => [row.providerAccountId, row.alias]));
    expect(aliases).toEqual({ [homeAccountId]: null, [unnamedAccountId]: `Fixture Coder (Instance Test Endpoint · ${unnamedAccountId.slice(-6)})` });
    // The same model from another provider without an account is named after that provider.
    expect((await addModel("fixture-coder", otherProviderId)).status).toBe(201);

    // A name of the person's own that another model has is refused, at an add and at a rename.
    const taken = await request(`/${instanceId}/models`, {
      method: "POST",
      body: JSON.stringify({ modelId: "other-model", providerId: otherProviderId, alias: "fixture coder" }),
    });
    expect(taken.status).toBe(409);
    expect(await taken.json()).toEqual({ error: "Another model on this instance already has this name", code: "model_name_conflict" });
    const [home] = await db.select({ id: schema.instanceModels.id }).from(schema.instanceModels)
      .where(and(eq(schema.instanceModels.instanceId, instanceId), eq(schema.instanceModels.modelId, "fixture-coder"), eq(schema.instanceModels.providerAccountId, homeAccountId)));
    const [unnamed] = await db.select({ id: schema.instanceModels.id }).from(schema.instanceModels)
      .where(and(eq(schema.instanceModels.instanceId, instanceId), eq(schema.instanceModels.modelId, "fixture-coder"), eq(schema.instanceModels.providerAccountId, unnamedAccountId)));
    const rename = (id: string, alias: string | null) => request(`/${instanceId}/models/${id}`, { method: "PUT", body: JSON.stringify({ alias }) });
    expect((await rename(unnamed!.id, null)).status).toBe(409);
    expect((await rename(unnamed!.id, "Fixture Coder (Instance Test Other)")).status).toBe(409);
    expect((await rename(unnamed!.id, "Work Coder")).status).toBe(200);
    expect((await rename(home!.id, null)).status).toBe(200);
    expect((await rename(home!.id, "Home Coder")).status).toBe(200);

    const { buildInstanceModelIndex, invalidateModelResolutionCache } = await import("../services/model-resolution");
    invalidateModelResolutionCache(instanceId);
    const index = await buildInstanceModelIndex(instanceId);
    const coders = index.advertisedModels.filter((entry) => entry.modelId === "fixture-coder")
      .map((entry) => `${entry.displayName}|${entry.providerAccountId ?? "-"}`).sort();
    expect(coders).toEqual([`Fixture Coder (Instance Test Other)|-`, `Home Coder|${homeAccountId}`, `Work Coder|${unnamedAccountId}`]);
    expect(index.routesByName.get("work coder")?.providerAccountId).toBe(unnamedAccountId);
  });

  test("models switched on from a provider's list are added per account where their name is free", async () => {
    const batchHome = await addProviderModels(["fixture-coder", "kimi-k2", "kimi-k2"], endpointProviderId, homeAccountId);
    expect(await batchHome.json()).toEqual({ added: 1, nameInUse: [] });
    // `provider/kimi-k2` is the home account's already: the other account's copy is added by hand, under its own name.
    const batchUnnamed = await addProviderModels(["kimi-k2", "fixture-coder"], endpointProviderId, unnamedAccountId);
    expect(await batchUnnamed.json()).toEqual({ added: 0, nameInUse: ["kimi-k2"] });
    expect(await storedRoutes("kimi-k2")).toEqual([`${homeAccountId}:provider`]);
    expect((await addModel("kimi-k2", endpointProviderId, unnamedAccountId)).status).toBe(201);

    // Removing one account's models leaves the other account's.
    expect((await removeProviderModels({ providerId: endpointProviderId, providerAccountId: 42 })).status).toBe(400);
    const removed = await removeProviderModels({ providerId: endpointProviderId, providerAccountId: homeAccountId, models: ["kimi-k2"] });
    expect(await removed.json()).toEqual({ removed: 1 });
    expect(await storedRoutes("kimi-k2")).toEqual([`${unnamedAccountId}:custom`]);
    expect(await (await removeProviderModels({ providerId: endpointProviderId, models: ["kimi-k2"] })).json()).toEqual({ removed: 1 });
  });

  test("copies stored under one name by an older release, or under a group's name, still route under names of their own", async () => {
    // The previous release runs on the same database after a rollback and checks no names: an unnamed second copy is
    // refused (idx_instance_models_unnamed_route), but one the person names like the first, or a provider copy beside
    // one whose alias (which a provider copy's name ignores) was set, is stored.
    const unnamedCopy = await db.insert(schema.instanceModels).values({ id: `${prefix}-legacy-0`, instanceId, modelId: "qwen3-32b",
      providerId: endpointProviderId, providerAccountId: unnamedAccountId, source: "custom" }).then(() => null, (error: unknown) => error);
    expect(unnamedCopy).not.toBeNull();
    await db.insert(schema.instanceModels).values([
      { id: `${prefix}-legacy-1`, instanceId, modelId: "legacy-coder", providerId: endpointProviderId, providerAccountId: homeAccountId, source: "custom" },
      { id: `${prefix}-legacy-2`, instanceId, modelId: "legacy-coder", providerId: endpointProviderId, providerAccountId: unnamedAccountId, source: "custom", alias: "Legacy Coder" },
      { id: `${prefix}-legacy-3`, instanceId, modelId: "legacy-batch", providerId: endpointProviderId, providerAccountId: homeAccountId, source: "provider", alias: "Unused" },
      { id: `${prefix}-legacy-4`, instanceId, modelId: "legacy-batch", providerId: endpointProviderId, providerAccountId: unnamedAccountId, source: "provider" },
    ]);
    // A group entry added later takes a name a direct model has ("Home Coder", from the test above).
    const groupId = `${prefix}-group`;
    await db.insert(schema.modelGroups).values({ id: groupId, userId: userAId, name: "Instance test group" });
    await db.insert(schema.modelGroupEntries).values({ id: `${prefix}-group-entry`, groupId, modelId: "group-coder", providerId: otherProviderId, alias: "Home Coder" });
    await db.update(schema.instances).set({ modelGroupId: groupId }).where(eq(schema.instances.id, instanceId));

    const { buildInstanceModelIndex, invalidateModelResolutionCache } = await import("../services/model-resolution");
    invalidateModelResolutionCache(instanceId);
    const index = await buildInstanceModelIndex(instanceId);
    const unnamedLabel = `Instance Test Endpoint · ${unnamedAccountId.slice(-6)}`;
    const offered = (modelId: string) => index.advertisedModels.filter((entry) => entry.modelId === modelId)
      .map((entry) => `${entry.displayName}|${entry.providerAccountId ?? "-"}`).sort();
    expect(offered("legacy-coder")).toEqual([`Legacy Coder (${unnamedLabel})|${unnamedAccountId}`, `Legacy Coder|${homeAccountId}`]);
    expect(offered("legacy-batch")).toEqual([
      `${endpointProviderId}/legacy-batch (${unnamedLabel})|${unnamedAccountId}`,
      `${endpointProviderId}/legacy-batch|${homeAccountId}`,
    ]);
    expect(offered("group-coder")).toEqual(["Home Coder|-"]);
    expect(offered("fixture-coder")).toContain(`Home Coder (Home GPU)|${homeAccountId}`);
    expect(index.routesByName.get(`legacy coder (${unnamedLabel})`.toLowerCase())?.providerAccountId).toBe(unnamedAccountId);
    expect(index.routesByName.get("default")?.modelId).toBe("group-coder");

    // A new name is checked against the names as they are offered, labels included.
    const taken = await request(`/${instanceId}/models`, {
      method: "POST",
      body: JSON.stringify({ modelId: "other-model", providerId: otherProviderId, alias: `Legacy Coder (${unnamedLabel})` }),
    });
    expect(taken.status).toBe(409);
    expect(await taken.json()).toMatchObject({ code: "model_name_conflict" });

    // A copy of a route the group offers already still needs a name of its own beside an unnamed copy.
    expect((await addModel("group-coder", otherProviderId, otherProviderAccountId)).status).toBe(201);
    expect((await addModel("group-coder", otherProviderId)).status).toBe(201);
    const groupCoders = (await db.select({ alias: schema.instanceModels.alias }).from(schema.instanceModels)
      .where(and(eq(schema.instanceModels.instanceId, instanceId), eq(schema.instanceModels.modelId, "group-coder"))))
      .map((row) => row.alias ?? "-").sort();
    expect(groupCoders).toEqual(["-", "Group Coder (Instance Test Other)"]);
  });

  test("a copy beside an unnamed copy the group offers already gets a name of its own, also at a rename and a batch", async () => {
    const seqInstance = `${prefix}-instance-seq`;
    const seqGroup = `${prefix}-group-seq`;
    await db.insert(schema.modelGroups).values({ id: seqGroup, userId: userAId, name: "Instance test sequence group" });
    await db.insert(schema.modelGroupEntries).values([
      { id: `${prefix}-seq-entry-1`, groupId: seqGroup, modelId: "seq-coder", providerId: otherProviderId, alias: "My Coder" },
      { id: `${prefix}-seq-entry-2`, groupId: seqGroup, modelId: "seq-batch", providerId: otherProviderId, alias: "My Batch", position: 1 },
    ]);
    await db.insert(schema.instances).values({ id: seqInstance, userId: userAId, name: "Sequence", modelGroupId: seqGroup });
    const send = (path: string, method: string, body: unknown) =>
      request(`/${seqInstance}${path}`, { method, body: JSON.stringify(body) });
    const add = (providerAccountId?: string) => send("/models", "POST", { modelId: "seq-coder", providerId: otherProviderId, ...(providerAccountId ? { providerAccountId } : {}), source: "custom" });

    // The group offers seq-coder from the provider without an account; a direct copy of that route goes unnamed.
    expect((await add()).status).toBe(201);
    const second = await add(otherProviderAccountId);
    expect(second.status).toBe(201);
    const { id } = await second.json() as { id: string };
    const [stored] = await db.select({ alias: schema.instanceModels.alias }).from(schema.instanceModels).where(eq(schema.instanceModels.id, id));
    expect(stored?.alias).toBe("Seq Coder (Other kind)");
    const cleared = await send(`/models/${id}`, "PUT", { alias: "" });
    expect(cleared.status).toBe(409);
    expect(await cleared.json()).toEqual({ error: "Another model on this instance already has this name", code: "model_name_conflict" });

    // The same with models switched on from the provider's list.
    const batch = (providerAccountId?: string) => send("/provider-models", "POST", { providerId: otherProviderId, ...(providerAccountId ? { providerAccountId } : {}), models: ["seq-batch"] });
    expect(await (await batch()).json()).toEqual({ added: 1, nameInUse: [] });
    expect(await (await batch(otherProviderAccountId)).json()).toEqual({ added: 0, nameInUse: ["seq-batch"] });
  });
});
