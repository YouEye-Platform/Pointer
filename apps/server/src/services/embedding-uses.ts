import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../db";

/**
 * Which app asked which model for embeddings. An app stores what the model answered and compares later answers with
 * it, so another model makes its search useless until it is built again: whoever removes the model is told which apps
 * those are, also long after the usage log forgot the requests.
 */

type Use = { instanceId: string; providerId: string; model: string };

/** An app that indexes asks many times a second; its row is written once an hour. */
const WRITE_EVERY_MS = 60 * 60_000;
const MAX_WRITTEN = 5_000;
const written = new Map<string, number>();

/** Remember an answered embedding request. Never throws: the answer is the caller's whatever happens here. */
export async function recordEmbeddingUse({ instanceId, providerId, model }: Use, now = Date.now()): Promise<void> {
  const key = JSON.stringify([instanceId, providerId, model]);
  if (now - (written.get(key) ?? -Infinity) < WRITE_EVERY_MS) return;
  if (written.size >= MAX_WRITTEN) written.clear();
  written.set(key, now);
  try {
    await db.insert(schema.embeddingUses).values({ instanceId, providerId, model })
      .onConflictDoUpdate({ target: [schema.embeddingUses.instanceId, schema.embeddingUses.providerId, schema.embeddingUses.model],
        set: { lastUsedAt: sql`now()` } });
  } catch {
    written.delete(key);
    console.warn("[pointer] An embedding model's use by an app could not be recorded");
  }
}

export type EmbeddingUser = { instanceId: string; name: string; providerId: string; model: string; lastUsedAt: Date };

/** The apps of `groupId` that used these models for embeddings. */
export async function embeddingUsers(groupId: string, models: readonly { providerId: string; model: string }[]): Promise<EmbeddingUser[]> {
  if (!models.length) return [];
  return db.select({ instanceId: schema.instances.id, name: schema.instances.name, providerId: schema.embeddingUses.providerId,
    model: schema.embeddingUses.model, lastUsedAt: schema.embeddingUses.lastUsedAt })
    .from(schema.embeddingUses)
    .innerJoin(schema.instances, eq(schema.instances.id, schema.embeddingUses.instanceId))
    .where(and(eq(schema.instances.modelGroupId, groupId),
      inArray(schema.embeddingUses.providerId, [...new Set(models.map(row => row.providerId))]),
      inArray(schema.embeddingUses.model, [...new Set(models.map(row => row.model))])))
    .orderBy(schema.instances.name);
}
