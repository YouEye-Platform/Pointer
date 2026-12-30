import { createHash } from "node:crypto";
import { modelLabel } from "@pointer/contracts/model-label";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db";
import { enginePool, initialEngineConfig } from "./engine";
import { acquireCatalogWriteLock, holdCatalogRebuild, scheduleCatalogReconciliation, stageProviderInventorySnapshot } from "./catalog-reconciliation";
import { invalidateModelResolutionCache } from "./model-resolution";
import { resolveModelKinds } from "./model-kind";
import type { ListedModel } from "./provider-models";
import { sourceSync } from "./source-sync";
import { engineModelMetadata, storedKindEvidence } from "./engine-model-metadata";
import { modelTypes } from "./model-types";
import { readOwnerLists, rememberedList, saveListFingerprint } from "./provider-lists";
import { alignMediaDefault, engineOffer, refreshEngineModels, removeUnofferedConnections, usableConnections } from "./engine-connections";

const providerSchema = z.object({
  name: z.string().min(1), adapter: z.string(), baseUrl: z.string(),
  disabled: z.boolean().optional(), hasApiKey: z.boolean().optional(), hasHeaders: z.boolean().optional(),
  authMode: z.string().optional(),
});
const modelSchema = z.object({
  provider: z.string(), id: z.string().min(1), namespaced: z.string().min(1),
  displayName: z.string().optional(), disabled: z.boolean().optional(),
  displayNameSource: z.string().optional(),
  native: z.boolean().optional(), initialSelectionPending: z.boolean().optional(),
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  inputModalities: z.array(z.string()).optional(),
  supportsTools: z.boolean().optional(),
  supportsReasoning: z.boolean().optional(),
  reasoningEfforts: z.array(z.string()).optional(),
});
// Reference catalog rows name models with a creator prefix; engine rows usually don't.
const referencePrefixes = ["", "openai/", "anthropic/", "google/", "meta-llama/", "mistralai/", "deepseek/", "qwen/", "x-ai/", "z-ai/", "moonshotai/"];
const outputModalitiesSchema = z.object({ architecture: z.object({ output_modalities: z.array(z.string()) }) });

/** The reference catalog's output modalities by engine model id, when it knows the model. */
async function referenceOutputModalities(): Promise<(id: string) => string[] | undefined> {
  const rows = await db.select({ id: schema.modelCatalog.modelId, raw: schema.modelCatalog.rawMetadata }).from(schema.modelCatalog);
  const byId = new Map<string, string[]>();
  for (const row of rows) {
    const parsed = outputModalitiesSchema.safeParse(row.raw);
    if (parsed.success) byId.set(row.id.toLowerCase(), parsed.data.architecture.output_modalities);
  }
  return id => {
    for (const prefix of referencePrefixes) {
      const found = byId.get((prefix + id).toLowerCase());
      if (found) return found;
    }
    return undefined;
  };
}

const storedVoices = (raw: unknown) => {
  const voices = (raw as { voices?: unknown } | null | undefined)?.voices;
  return Array.isArray(voices) ? voices.filter((voice): voice is string => typeof voice === "string") : undefined;
};
const identity = (prefix: string, ...parts: string[]) =>
  prefix + createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

/** Each owner's sync under way, until its models are saved. It never rejects. */
const ownerSyncs = new Map<string, Promise<void>>();

/** Told by each sync, once the models are saved, which of the owner's usable connections had none, and when the engine
 *  had given its list (app providers register here). */
type SyncHook = (owner: string, empty: readonly string[], listed: number) => void;
const syncHooks: SyncHook[] = [];
export function onCatalogSync(hook: SyncHook) { syncHooks.push(hook); }

/**
 * Project non-secret engine inventory into Pointer's catalog and account scopes. Settles once a catalog rebuild with
 * this inventory is done. `onRead`: the engine is no longer needed. `onSaved`: the models are saved and only the
 * rebuild, which serves everyone who waits for one, is still to come. `changed`: connections whose list the engine reads
 * again first.
 */
export function syncEngineCatalog(owner: string, includeReference = true, onRead?: () => void, onSaved?: () => void,
  changed: readonly string[] = []) {
  // Keep discovery and what it saves in order for this owner. An older sync must not overwrite a newer snapshot. The
  // rebuild is not part of that: it reads what is saved by then, whoever saved it.
  const previous = ownerSyncs.get(owner);
  const inventory = (previous ?? Promise.resolve()).then(() => syncOwnerInventory(owner, onRead, changed));
  const saved = inventory.then(() => undefined, () => undefined).finally(() => { if (ownerSyncs.get(owner) === saved) ownerSyncs.delete(owner); });
  ownerSyncs.set(owner, saved);
  return inventory.then(result => publishInventory(result, includeReference, onSaved));
}

/** Until the owner's sync that is under way, if any, has saved what it read, or failed. */
export const ownerSyncSaved = (owner: string): Promise<void> => ownerSyncs.get(owner) ?? Promise.resolve();
/** Whether a sync of the owner that starts now would first wait for another. */
export const ownerSyncUnderWay = (owner: string): boolean => ownerSyncs.has(owner);

type SavedInventory = { connections: number; models: number; release: () => void };

async function syncOwnerInventory(owner: string, onRead: (() => void) | undefined, changedLists: readonly string[]): Promise<SavedInventory> {
  let listed = 0;
  // Hold one engine lease while gathering both projections, including response
  // consumption. Invalid or failed discovery never erases the previous inventory.
  const inventory = await enginePool.run(owner, initialEngineConfig, async engine => {
    // What the engine still stores for providers Pointer no longer offers goes first; it would never be usable.
    await removeUnofferedConnections(engine).catch(() => console.log("[pointer] Stored connections of providers no longer offered could not be checked"));
    const readProviders = async () => {
      const providers = await engine.providers();
      if (!providers.ok) { await providers.body?.cancel(); throw new Error("Provider discovery failed"); }
      return z.array(providerSchema).parse(await providers.json());
    };
    let providerRows = await readProviders();
    // Only a usable connection (an offered provider with a key, a working sign-in or a local server) has models.
    const usable = await usableConnections(engine, providerRows, await engineOffer(engine));
    // Image and transcription jobs: a failure here leaves them where they were and the next sync tries again; the
    // models are still refreshed.
    const aligned = await alignMediaDefault(engine, providerRows, usable)
      .catch(() => { console.log("[pointer] The connection for image and transcription jobs could not be changed; the next sync tries again"); return true; });
    if (aligned) providerRows = await readProviders();
    const readModels = async () => {
      const models = await engine.management("/api/models");
      if (!models.ok) { await models.body?.cancel(); throw new Error("Model discovery failed"); }
      return z.array(modelSchema).parse(await models.json());
    };
    // One the engine cannot read keeps its last list there.
    const refreshed: string[] = [];
    for (const name of changedLists) if (usable.get(name) && await refreshEngineModels(engine, name).catch(() => false)) refreshed.push(name);
    let modelRows = await readModels();
    listed = Date.now();
    // Pointer groups alone decide which routes an app can use. The private
    // engine's discovery visibility must not introduce a second selection gate.
    let changed = false;
    for (const provider of providerRows.filter(row => !row.disabled && usable.get(row.name))) {
      const rows = modelRows.filter(row => row.provider === provider.name);
      if (!rows.some(row => row.disabled) || rows.some(row => row.initialSelectionPending)) continue;
      const result = await engine.management("/api/model-visibility", { method: "PUT",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ scope: "provider", provider: provider.name,
          enabled: true, targets: rows.map(row => ({ id: row.id, native: row.native === true })) }) });
      await result.body?.cancel();
      if (!result.ok) throw new Error("Model availability could not be synchronized");
      changed = true;
    }
    if (changed) modelRows = await readModels();
    return Response.json({ providers: providerRows, models: modelRows, refreshed, usable: [...usable].filter(([, value]) => value).map(([name]) => name) });
  });
  const discovered = await inventory.json() as DiscoveredInventory;
  onRead?.();
  // A rebuild that has not started takes these models along.
  const release = holdCatalogRebuild();
  try {
    return { ...await saveInventory(owner, discovered, listed), release };
  } catch (error) { release(); throw error; }
}

type DiscoveredInventory = { providers: z.infer<typeof providerSchema>[]; models: z.infer<typeof modelSchema>[]; usable: string[]; refreshed: string[] };

async function saveInventory(owner: string, discovered: DiscoveredInventory, listed: number) {
  const usableNames = new Set(discovered.usable);
  // Each connection's own list, read without the engine: what it says its models do, and the ones the engine hides. Also
  // of one that is not usable: some show their list without a key, and one taken note of wakes no engine again.
  const [referenceOutput, types, lists] = await Promise.all([referenceOutputModalities(), modelTypes(), readOwnerLists(owner, discovered.providers.map(row => row.name))]);
  let count = 0;
  for (const provider of discovered.providers) {
    // Custom endpoints with the same short name can represent different owners'
    // inventories. Keep their binding identities independent and stable.
    // An explicitly migrated binding retains its product UUIDs and route
    // references. New providers continue to receive owner-scoped identities.
    const [bound] = await db.select().from(schema.providerAccounts).where(and(
      eq(schema.providerAccounts.userId, owner), eq(schema.providerAccounts.engineProvider, provider.name),
    )).limit(1);
    const providerId = bound?.providerId ?? identity("ep_", owner, provider.name);
    const accountId = bound?.id ?? identity("pa_", owner, provider.name);
    // A connection that is not usable keeps its model identities (saved groups keep their entries) but offers none.
    const models: z.infer<typeof modelSchema>[] = usableNames.has(provider.name)
      ? discovered.models.filter(row => row.provider === provider.name && !row.disabled) : [];
    const list = lists.get(provider.name);
    const listed = new Map(list?.map(model => [model.id, model]));
    const records = await db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"engine-catalog:" + owner}))`);
      // A catalog rebuild writes everyone's models in an order of its own.
      await acquireCatalogWriteLock(tx);
      if (!bound) await tx.insert(schema.providers).values({
        id: providerId, name: provider.name, type: "openai-compatible", baseUrl: provider.baseUrl,
        status: provider.disabled ? "disabled" : "active", isBuiltin: false,
      }).onConflictDoUpdate({ target: schema.providers.id, set: {
        baseUrl: provider.baseUrl, status: provider.disabled ? "disabled" : "active", updatedAt: new Date(),
      } });
      await tx.insert(schema.providerAccounts).values({
        id: accountId, userId: owner, providerId, engineProvider: provider.name,
        baseUrl: provider.baseUrl, status: provider.disabled ? "disabled" : "active",
      }).onConflictDoUpdate({ target: schema.providerAccounts.id, set: { baseUrl: provider.baseUrl, updatedAt: new Date() } });
      await tx.update(schema.providerAccounts).set({ status: provider.disabled ? "disabled" : "active", updatedAt: new Date() })
        .where(eq(schema.providerAccounts.id, accountId));
      const previousModels = await tx.select({ model: schema.providerModels })
        .from(schema.providerModels).where(eq(schema.providerModels.providerId, providerId));
      const previousAvailable = new Set((await tx.select({ id: schema.providerAccountModels.providerModelId }).from(schema.providerAccountModels)
        .where(eq(schema.providerAccountModels.providerAccountId, accountId))).map(row => row.id));
      const retained = new Map(previousModels.map(row => [row.model.providerModelId, row.model]));
      const evidence = (id: string) => {
        const { corrected, stated } = storedKindEvidence(retained.get(id)?.rawMetadata);
        // A list that could not be read leaves what it last said.
        return { id, corrected, stated: list ? listed.get(id)?.kinds : stated, typed: types(id), outputModalities: referenceOutput(id) };
      };
      // A model the engine hides is added when it does something besides chat: the engine knows best what chats.
      const present = new Set(models.map(model => model.id));
      const hidden = !usableNames.has(provider.name) ? [] : list
        ? list.filter(model => !present.has(model.id) && resolveModelKinds(evidence(model.id)).some(kind => kind !== "chat"))
        : previousModels.filter(({ model }) => !present.has(model.providerModelId) && previousAvailable.has(model.id)
          && (model.rawMetadata as { ownList?: unknown } | null)?.ownList === true)
          .map(({ model }): ListedModel => ({ id: model.providerModelId, name: model.displayName ?? undefined, contextWindow: model.contextWindow ?? undefined }));
      const own = new Set(hidden.map(model => model.id));
      const offered = [...models, ...hidden.map(model => ({ provider: provider.name, id: model.id, namespaced: `${provider.name}/${model.id}`,
        ...(model.name ? { displayName: model.name } : { displayNameSource: "fallback" }),
        ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}) }) as z.infer<typeof modelSchema>)];
      // Replace availability only after a successful complete engine discovery.
      // Keep provider model identities so saved groups survive disappearance.
      await tx.delete(schema.providerAccountModels).where(eq(schema.providerAccountModels.providerAccountId, accountId));
      const records = [];
      for (const model of offered) {
        const kinds = evidence(model.id);
        // Live voice and music have no route here.
        if (!resolveModelKinds(kinds).length) continue;
        const kept = retained.get(model.id);
        const id = kept?.id ?? identity("pm_", providerId, model.namespaced);
        const voices = list ? listed.get(model.id)?.voices : storedVoices(kept?.rawMetadata);
        const values = {
          id, providerId, modelId: kept?.modelId ?? model.namespaced, providerModelId: model.id,
          displayName: modelLabel(model), contextWindow: model.contextWindow ?? null,
          maxOutput: model.maxOutputTokens ?? null, supportsVision: model.inputModalities?.includes("image") ?? false,
          supportsTools: model.supportsTools ?? null,
          rawMetadata: engineModelMetadata(model, { ...kinds, voices, ownList: own.has(model.id) }),
        };
        await tx.insert(schema.providerModels).values(values)
          .onConflictDoUpdate({ target: schema.providerModels.id, set: values });
        await tx.insert(schema.providerAccountModels).values({
          id: identity("pam_", accountId, id), providerAccountId: accountId, providerModelId: id,
          discoveredAt: new Date(), rawMetadata: values.rawMetadata,
        }).onConflictDoUpdate({ target: schema.providerAccountModels.id, set: { discoveredAt: new Date(), rawMetadata: values.rawMetadata } });
        records.push({ ...values, providerName: provider.name, rawModelId: model.id, engineInventory: true,
          // Presentation fallback must not become invented provider identity evidence.
          displayName: model.displayNameSource === "fallback" ? model.id : model.displayName ?? model.id,
          existingModelId: values.modelId, inputPrice: null, outputPrice: null,
          supportsTools: model.supportsTools ?? false, supportsStreaming: true,
        });
      }
      return records;
    });
    // A list that changed counts as taken only once the engine has read it again too: until then it may have answered
    // from its older one, and the next round has to come back for the rest.
    if (list && (!usableNames.has(provider.name) || discovered.refreshed.includes(provider.name) || await rememberedList(accountId, list) !== "other"))
      await saveListFingerprint(accountId, list);
    if (records.length) {
      await stageProviderInventorySnapshot({ providerId, providerName: provider.name, sourceUrl: provider.baseUrl, records });
      count += records.length;
    }
  }
  // A removed connection must immediately cease to be selectable/routable.
  const names = new Set(discovered.providers.map(row => row.name));
  const prior = await db.select().from(schema.providerAccounts).where(and(
    eq(schema.providerAccounts.userId, owner), isNotNull(schema.providerAccounts.engineProvider),
  ));
  for (const account of prior) if (!names.has(account.engineProvider!))
    await db.update(schema.providerAccounts).set({ status: "disabled", updatedAt: new Date() })
      .where(eq(schema.providerAccounts.id, account.id));
  const empty = discovered.usable.filter(name => !discovered.models.some(row => row.provider === name && !row.disabled));
  if (empty.length) for (const hook of syncHooks) hook(owner, empty, listed);
  return { connections: discovered.providers.length, models: count };
}

async function publishInventory({ connections, models, release }: SavedInventory, includeReference: boolean, onSaved?: () => void) {
  let catalogWarning: string | undefined;
  if (includeReference) {
    // Reading the sources can take long; others' rebuilds do not wait for it.
    release();
    // Reference metadata and benchmark evidence are one catalog, including on
    // installations that deliberately turn periodic background jobs off.
    const states = await sourceSync.states();
    const failures: string[] = [];
    for (const state of states) {
      const attempted = state.lastAttemptAt ? new Date(state.lastAttemptAt).getTime() : 0;
      if ((state.stale || state.status === "never_synced") && Date.now() - attempted > 15 * 60_000) {
        try { await sourceSync.refresh(state.sourceId); }
        catch { failures.push(state.sourceId); }
      }
    }
    if (failures.length) catalogWarning = `Connected models refreshed. Catalog sources unavailable: ${failures.join(", ")}. Previously saved evidence is retained.`;
  }
  const rebuilt = models || includeReference ? scheduleCatalogReconciliation() : undefined;
  release();
  onSaved?.();
  await rebuilt;
  invalidateModelResolutionCache();
  return { connections, models, ...(catalogWarning ? { catalogWarning } : {}) };
}
