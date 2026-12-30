import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { EngineProcess } from "@pointer/engine";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { assertCatalogPostgresTestDatabase } from "./catalog-postgres-test-safety";
import { holdCatalogRebuild, scheduleCatalogReconciliation } from "./catalog-reconciliation";
import { enginePool } from "./engine";
import { syncEngineCatalog } from "./engine-catalog";

const enabled = process.env.CATALOG_POSTGRES_TEST === "1";
const check = enabled ? test : test.skip;
const CATALOG_LOCK = 1_347_373_902;

/** What each person's engine lists. */
const engineModels = new Map<string, string[]>();
const NAME = "custom-home";
const realRun = enginePool.run;

/** Stand-in engine with one custom endpoint; any other list it is asked for is empty. */
function fakeEngine(owner: string) {
  const providers = [{ name: NAME, adapter: "openai-chat", baseUrl: "http://models.test/v1", keyOptional: true, hasApiKey: true }];
  const models = () => engineModels.get(owner)!.map(id => ({ provider: NAME, id, namespaced: `${NAME}/${id}`, displayName: id }));
  return {
    providers: async () => Response.json(providers),
    management: async (path: string) => path === "/api/models" ? Response.json(models())
      : path === "/api/providers" ? Response.json(providers) : Response.json({ providers: [], accounts: [], keys: [] }),
    defaultProvider: async () => "openai",
  } as unknown as EngineProcess;
}

const generations = async () => (await db.select({ state: schema.catalogGenerations.state }).from(schema.catalogGenerations)).map(row => row.state);

/** The models of a person that the active catalog serves. */
async function served(owner: string) {
  const rows = await db.select({ id: schema.providerModels.providerModelId }).from(schema.catalogGenerationProviderRoutes)
    .innerJoin(schema.catalogGenerations, eq(schema.catalogGenerations.id, schema.catalogGenerationProviderRoutes.generationId))
    .innerJoin(schema.providerModels, eq(schema.providerModels.id, schema.catalogGenerationProviderRoutes.providerModelId))
    .innerJoin(schema.providerAccounts, eq(schema.providerAccounts.providerId, schema.providerModels.providerId))
    .where(sql`${schema.catalogGenerations.state} = 'active' and ${schema.providerAccounts.userId} = ${owner}`);
  return rows.map(row => row.id).sort();
}

async function people(...names: string[]) {
  const ids = names.map(name => `${name}-${crypto.randomUUID()}`);
  for (const id of ids) await db.insert(schema.users).values({ id, email: `${id}@example.test`, name: id, passwordHash: "fixture-not-a-hash", role: "user" });
  return ids;
}

/** Hold the catalog's write lock while `work` runs. */
const whileLocked = (work: () => Promise<void>) => db.transaction(async tx => {
  await tx.execute(sql`select pg_advisory_xact_lock(${CATALOG_LOCK})`);
  await work();
});

beforeAll(() => {
  if (!enabled) return;
  assertCatalogPostgresTestDatabase();
  enginePool.run = ((owner: string, _initial: unknown, action: (engine: EngineProcess) => Promise<Response>) => action(fakeEngine(owner))) as typeof enginePool.run;
});
beforeEach(async () => {
  if (enabled) await db.transaction(async tx => {
    // Not a line for every table that goes with these.
    await tx.execute(sql`set local client_min_messages = warning`);
    await tx.execute(sql`truncate table users, providers, catalog_generations, source_snapshots cascade`);
  });
});
afterAll(() => { enginePool.run = realRun; });

check("five people's syncs at once leave two catalog generations at most, and each has their models when their sync answers", async () => {
  const owners = await people("ana", "ben", "cleo", "dan", "eva");
  for (const [index, owner] of owners.entries()) engineModels.set(owner, [`shared-model`, `own-model-${index}`]);
  await Promise.all(owners.map(async (owner, index) => {
    expect(await syncEngineCatalog(owner, false)).toMatchObject({ connections: 1, models: 2 });
    expect(await served(owner)).toEqual([`own-model-${index}`, "shared-model"]);
  }));
  expect((await generations()).length).toBeLessThanOrEqual(2);
});

check("a sync with nothing new writes no generation, whoever of the people with the same models it is for", async () => {
  const owners = await people("ana", "ben", "cleo");
  for (const owner of owners) engineModels.set(owner, ["gpt-4o-mini", "qwen3:0.6b", "mystery-model"]);
  for (const owner of owners) await syncEngineCatalog(owner, false);
  const before = (await generations()).length;
  for (const owner of [...owners, owners[1]!, owners[0]!]) await syncEngineCatalog(owner, false);
  expect((await generations()).length).toBe(before);
  // A model that is new still makes one.
  engineModels.set(owners[0]!, ["gpt-4o-mini", "qwen3:0.6b", "mystery-model", "another-model"]);
  await syncEngineCatalog(owners[0]!, false);
  expect((await generations()).length).toBe(before + 1);
});

check("a rebuild that fails fails every sync that shares it, and the next one works", async () => {
  const owners = await people("ana", "ben", "cleo", "dan", "eva");
  for (const owner of owners) engineModels.set(owner, [`model-of-${owner}`]);
  await db.execute(sql`create or replace function fixture_refuse() returns trigger language plpgsql as $$ begin raise exception 'fixture: no room'; end $$`);
  await db.execute(sql`create trigger fixture_refuse before insert on catalog_generations for each row when (new.state = 'building') execute function fixture_refuse()`);
  try {
    const results = await Promise.allSettled(owners.map(owner => syncEngineCatalog(owner, false)));
    expect(results.map(result => result.status)).toEqual(owners.map(() => "rejected"));
    // Each rebuild that fails is on record, so this counts them all: one that finds nothing new leaves no trace.
    expect((await generations()).length).toBeGreaterThan(0);
    expect((await generations()).length).toBeLessThanOrEqual(2);
  } finally {
    await db.execute(sql`drop trigger fixture_refuse on catalog_generations`);
    await db.execute(sql`drop function fixture_refuse()`);
  }
  await syncEngineCatalog(owners[0]!, false);
  for (const owner of owners) expect(await served(owner)).toEqual([`model-of-${owner}`]);
});

check("who asks while a rebuild runs shares the one after it; a change under way is waited for, but not for ever", async () => {
  const [owner] = await people("ana");
  engineModels.set(owner!, ["first-model"]);
  await syncEngineCatalog(owner!, false);
  let running: Promise<unknown> | undefined;
  let next: Promise<unknown> | undefined;
  await whileLocked(async () => {
    running = scheduleCatalogReconciliation();
    await Bun.sleep(50);
    next = scheduleCatalogReconciliation();
    expect(next).not.toBe(running);
    expect(scheduleCatalogReconciliation()).toBe(next as never);
  });
  await Promise.all([running, next]);

  let done = false;
  const release = holdCatalogRebuild();
  const held = scheduleCatalogReconciliation().then(() => { done = true; });
  await Bun.sleep(300);
  expect(done).toBe(false);
  release();
  await held;

  const stuck = holdCatalogRebuild();
  const from = Date.now();
  await scheduleCatalogReconciliation();
  expect(Date.now() - from).toBeGreaterThan(9_000);
  stuck();
}, 30_000);

check("a person's next sync need not wait for the rebuild of the one before, and reads the newer list", async () => {
  const [owner] = await people("ana");
  engineModels.set(owner!, ["old-model"]);
  const steps: string[] = [];
  const release = holdCatalogRebuild();
  const first = syncEngineCatalog(owner!, false, () => steps.push("read 1"), () => steps.push("saved 1")).then(() => steps.push("done 1"));
  const second = syncEngineCatalog(owner!, false, () => steps.push("read 2"), () => { steps.push("saved 2"); release(); });
  engineModels.set(owner!, ["new-model"]);
  await Promise.all([first, second]);
  expect(steps.slice(0, 4)).toEqual(["read 1", "saved 1", "read 2", "saved 2"]);
  expect(await served(owner!)).toEqual(["new-model"]);
});

check("a person's models are saved while the shared rebuild writes them all: both end well, whoever comes second", async () => {
  const [ana, ben] = await people("ana", "ben");
  const many = (owner: string) => Array.from({ length: 150 }, (_, index) => `model-${String((index * 37) % 150).padStart(3, "0")}-of-${owner}`);
  for (const owner of [ana!, ben!]) { engineModels.set(owner, many(owner)); await syncEngineCatalog(owner, false); }
  const waits = async (what: string) => (await db.execute(sql`select 1 from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()
    and wait_event_type = 'Lock' and wait_event = ${what}`)).length > 0;
  const until = async (ready: () => Promise<boolean>) => { for (let n = 0; n < 400; n++) { if (await ready()) return true; await Bun.sleep(10); } return false; };
  for (const [round, second] of [ben!, ana!, ben!, ana!].entries()) {
    engineModels.set(ana!, [...engineModels.get(ana!)!, `new-model-${round}`]);
    let first: Promise<unknown> | undefined, other: Promise<unknown> | undefined;
    await db.transaction(async tx => {
      await tx.execute(sql`lock table catalog_assets in share mode`);
      first = syncEngineCatalog(ana!, false);
      first.catch(() => {});
      // Ana's models are saved and the rebuild waits for the table, before it writes everyone's models.
      expect(await until(() => waits("relation"))).toBe(true);
      other = syncEngineCatalog(second, false);
      other.catch(() => {});
      let writing = 0;
      expect(await until(async () => await waits("advisory") || ((await db.execute(sql`select 1 from pg_stat_activity where datname = current_database()
        and pid <> pg_backend_pid() and xact_start is not null and query ilike 'insert into "provider%'`)).length > 0 && ++writing > 3))).toBe(true);
    });
    expect((await Promise.allSettled([first, other])).map(result => result.status === "rejected" ? String(result.reason?.cause ?? result.reason) : "saved")).toEqual(["saved", "saved"]);
    expect(await served(ana!)).toContain(`new-model-${round}`);
  }
}, 60_000);
