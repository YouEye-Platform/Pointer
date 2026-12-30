import { and, asc, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db";
import { servedJobs } from "./group-jobs";
import { liveGroupEntries } from "./live-entries";
import { MODEL_KINDS, type ModelKind } from "./model-kind";
import { publicModelNames } from "./model-resolution";
import { ownerServedKinds } from "./relay";

export type JobModel = {
  /** Exactly what a request sends as its `model`. */
  model: string;
  /** The name for a screen. */
  name: string;
  /** The provider's name for a screen. */
  provider: string;
};
export type GroupJob = { kind: ModelKind; models: JobModel[] };

/**
 * What an app connected to each of these groups gets, per job: the models of the group's list for it, in its order,
 * so the first is the one used. Only entries that can answer now are here: those of a connection that is on, still
 * offers the model and can be used for the job. A job without one is left out.
 */
export async function groupJobModels(owner: string, groupIds: readonly string[], live?: ReadonlySet<string>): Promise<Map<string, GroupJob[]>> {
  if (!groupIds.length) return new Map();
  const [works, serves, nameOf, rows] = await Promise.all([
    live ?? liveGroupEntries(owner, groupIds),
    ownerServedKinds(owner),
    publicModelNames(),
    db.select({
      id: schema.modelGroupEntries.id,
      groupId: schema.modelGroupEntries.groupId,
      modelId: schema.modelGroupEntries.modelId,
      alias: schema.modelGroupEntries.alias,
      kinds: schema.modelGroupEntries.kinds,
      providerModelId: schema.providerModels.providerModelId,
      raw: schema.providerModels.rawMetadata,
      accountRaw: schema.providerAccountModels.rawMetadata,
      engineProvider: schema.providerAccounts.engineProvider,
      provider: schema.providers.name,
    })
      .from(schema.modelGroupEntries)
      .innerJoin(schema.providerModels, eq(schema.providerModels.id, schema.modelGroupEntries.providerModelKey))
      .innerJoin(schema.providerAccounts, eq(schema.providerAccounts.id, schema.modelGroupEntries.providerAccountId))
      .innerJoin(schema.providers, eq(schema.providers.id, schema.modelGroupEntries.providerId))
      .innerJoin(schema.providerAccountModels, and(
        eq(schema.providerAccountModels.providerAccountId, schema.modelGroupEntries.providerAccountId),
        eq(schema.providerAccountModels.providerModelId, schema.modelGroupEntries.providerModelKey)))
      .where(and(inArray(schema.modelGroupEntries.groupId, [...groupIds]), eq(schema.modelGroupEntries.enabled, true)))
      .orderBy(asc(schema.modelGroupEntries.position), asc(schema.modelGroupEntries.createdAt), asc(schema.modelGroupEntries.id)),
  ]);

  const lists = new Map(groupIds.map(id => [id, new Map<ModelKind, JobModel[]>()]));
  for (const row of rows) {
    if (!works.has(row.id)) continue;
    const name = nameOf(row.alias, row.modelId);
    const answers = serves(row.engineProvider!);
    // An entry's main kind decides its name, as in the list an app reads.
    const jobs = servedJobs(row, row.accountRaw ?? row.raw);
    const model = jobs[0] === "embedding" ? row.providerModelId : name;
    for (const kind of jobs) {
      if (!answers.includes(kind)) continue;
      const jobsOf = lists.get(row.groupId)!;
      const models = jobsOf.get(kind) ?? [];
      // One embedding model through two connections has one name; the first in the group answers it.
      if (models.some(other => other.model === model)) continue;
      models.push({ model, name, provider: row.provider });
      jobsOf.set(kind, models);
    }
  }
  return new Map([...lists].map(([id, jobs]) => [id, MODEL_KINDS.flatMap(kind => jobs.has(kind) ? [{ kind, models: jobs.get(kind)! }] : [])]));
}
