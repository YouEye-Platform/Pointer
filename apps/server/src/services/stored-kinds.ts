import { createHash } from "node:crypto";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { acquireCatalogWriteLock } from "./catalog-reconciliation";
import { KIND_RULES, kindMetadata, storedKindEvidence } from "./engine-model-metadata";
import { resolveModelKinds, type ModelKind } from "./model-kind";
import { invalidateModelResolutionCache } from "./model-resolution";
import { modelTypes, modelTypesDigest, type ModelTypes } from "./model-types";
import { forgetReplacedLists } from "./provider-lists";

/**
 * The kinds of the models already in the database: worked out again when the rules or models.dev's types changed, from
 * what was stored with each model, without its provider or an engine; and a person's own correction.
 */

const REVISION = "model_kinds_revision";

type Raw = Record<string, unknown>;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** `raw` with its kinds worked out again, or undefined for a model no route serves. */
function reworked(id: string, raw: Raw, types: ModelTypes): Raw | undefined {
  const evidence = storedKindEvidence(raw);
  const kinds = resolveModelKinds({ id, typed: types(id), ...evidence });
  if (!kinds.length) return undefined;
  const { kind: _kind, kindRules: _rules, alsoKinds: _also, correctedKinds: _corrected, statedKinds: _stated, outputModalities: _output, ...rest } = raw;
  return { ...rest, ...kindMetadata(kinds, evidence) };
}

/** A sync of this owner's engine takes the same lock before it writes. */
const lockOwner = (tx: Tx, owner: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"engine-catalog:" + owner}))`);

/** Models the engine listed; what older releases stored for their own provider handlers has no such mark. */
const isEngineModel = (raw: unknown): raw is Raw => Boolean(raw) && typeof raw === "object" && typeof (raw as Raw).engineSelector === "string";

/** Its kinds are of these rules; a release from before them wrote the row when it ran in between (a rollback). */
const isWorkedOut = (raw: Raw) => raw.kindRules === KIND_RULES;

/**
 * Work out every stored kind again when the rules or the types changed since the last time, and otherwise what an older
 * release wrote since. Returns how many changed.
 */
export async function reworkStoredKinds(): Promise<number> {
  const revision = `${KIND_RULES}:${createHash("sha256").update(await modelTypesDigest()).digest("hex").slice(0, 16)}`;
  const [done] = await db.select({ value: schema.systemSettings.value }).from(schema.systemSettings).where(eq(schema.systemSettings.key, REVISION)).limit(1);
  await forgetReplacedLists();
  const current = done?.value === revision;
  const types = await modelTypes();
  const accounts = await db.select({ id: schema.providerAccounts.id, owner: schema.providerAccounts.userId, providerId: schema.providerAccounts.providerId })
    .from(schema.providerAccounts).where(and(isNotNull(schema.providerAccounts.engineProvider),
      // A start with nothing to do takes no lock.
      current ? sql`exists (select 1 from provider_models m where m.provider_id = ${schema.providerAccounts.providerId}
        and m.raw_metadata ? 'engineSelector' and coalesce(m.raw_metadata->>'kindRules', '') <> ${String(KIND_RULES)})` : undefined));
  let changed = 0;
  for (const account of accounts) changed += await db.transaction(async tx => {
    await lockOwner(tx, account.owner);
    // A catalog rebuild writes the same rows.
    await acquireCatalogWriteLock(tx);
    let count = 0;
    const models = await tx.select({ id: schema.providerModels.id, model: schema.providerModels.providerModelId, raw: schema.providerModels.rawMetadata })
      .from(schema.providerModels).where(eq(schema.providerModels.providerId, account.providerId));
    for (const row of models) {
      if (!isEngineModel(row.raw) || (current && isWorkedOut(row.raw))) continue;
      const raw = reworked(row.model, row.raw, types);
      if (!raw) {
        // Not offered any more; the model keeps its identity, so a saved group entry keeps its place.
        const gone = await tx.delete(schema.providerAccountModels).where(and(
          eq(schema.providerAccountModels.providerAccountId, account.id), eq(schema.providerAccountModels.providerModelId, row.id),
        )).returning({ id: schema.providerAccountModels.id });
        count += gone.length;
        await writeRaw(tx, row.id, { ...row.raw, kindRules: KIND_RULES });
      } else if (!Bun.deepEquals(raw, row.raw)) { await writeRaw(tx, row.id, raw); count++; }
    }
    return count;
  });
  const row = { key: REVISION, value: revision, updatedAt: new Date() };
  await db.insert(schema.systemSettings).values(row).onConflictDoUpdate({ target: schema.systemSettings.key, set: row });
  if (changed) invalidateModelResolutionCache();
  return changed;
}

async function writeRaw(tx: Tx, id: string, raw: Raw) {
  await tx.update(schema.providerModels).set({ rawMetadata: raw }).where(eq(schema.providerModels.id, id));
  await tx.update(schema.providerAccountModels).set({ rawMetadata: raw }).where(eq(schema.providerAccountModels.providerModelId, id));
}

/**
 * Set what a model of one of the owner's connections does, or with null go back to what is known about it. The first
 * kind is its main one. Undefined when the connection has no such model.
 */
export async function correctModelKinds(account: { userId: string; providerId: string }, providerModelKey: string, corrected: readonly ModelKind[] | null): Promise<ModelKind[] | undefined> {
  const types = await modelTypes();
  const kinds = await db.transaction(async tx => {
    await lockOwner(tx, account.userId);
    const [row] = await tx.select({ model: schema.providerModels.providerModelId, raw: schema.providerModels.rawMetadata })
      .from(schema.providerModels).where(and(eq(schema.providerModels.id, providerModelKey), eq(schema.providerModels.providerId, account.providerId))).limit(1);
    if (!row || !isEngineModel(row.raw)) return undefined;
    const evidence = storedKindEvidence(row.raw);
    if (corrected?.length) evidence.corrected = [...new Set(corrected)]; else delete evidence.corrected;
    // A model that is there keeps a kind, also where the rules would not offer it.
    const resolved = resolveModelKinds({ id: row.model, typed: types(row.model), ...evidence });
    const next = resolved.length ? resolved : ["chat" as const];
    const { kind: _kind, kindRules: _rules, alsoKinds: _also, correctedKinds: _corrected, ...rest } = row.raw;
    await writeRaw(tx, providerModelKey, { ...rest, ...kindMetadata(next, evidence) });
    return next;
  });
  if (kinds) invalidateModelResolutionCache();
  return kinds;
}
