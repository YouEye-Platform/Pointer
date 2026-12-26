import { createHash } from "node:crypto";
import type { EngineProcess } from "@pointer/engine";
import {
  APP_PROVIDER_PREFIX, engineProviderBody, parseAppProvider, type EngineProviderBody,
} from "@pointer/contracts/provider-file";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { z } from "zod";
import { db, schema } from "../db";
import { ensureExternalPerson, type ManagementPrincipal } from "../middleware/auth";
import { addGroupEntry } from "../routes/model-groups";
import { decrypt, encrypt } from "./encryption";
import { enginePool, initialEngineConfig, onEngineStart } from "./engine";
import { onCatalogSync, syncEngineCatalog } from "./engine-catalog";
import { engineOffer, engineProviders, releaseDefault, usableConnections, type EngineProvider } from "./engine-connections";
import { liveGroupEntries } from "./live-entries";
import { ManagedServiceError } from "./managed-contracts";
import { auditManagementAction } from "./management-audit";
import { storedModelKind } from "./model-kind";

/**
 * App providers: a Market app that serves AI models (an OpenAI-compatible API) is a provider in the YouEye AI of
 * everyone the app admits. The platform (the Control Panel) PUTs one record per app with the people it admits;
 * Pointer adds it to each person's engine as `app-<appId>`, one person at a time in the background, and keeps it there:
 * every engine start puts it right, and every 5 minutes the app's own model list is read so models the app gets later
 * (Ollama pulls them after it starts) reach the catalogs, also of a person whose catalog lost them (their engine asked
 * while the app did not answer yet). An app that was just started is read every few seconds until it answers. A person
 * may pause it but not change or remove it: it goes with the app. A person who had no working provider when they first
 * got one gets one of its models picked for them.
 */

/** `market:<appId>`, the record's id on the platform API. */
const APP_PROVIDER_ID = /^market:([a-z0-9][a-z0-9-]{0,62})$/;
/** An icon is a path on the box (the dashboard's own) or an https address. */
const ICON = /^(\/(?!\/)[A-Za-z0-9._~!$&'()*+,;=:@%/?-]{0,499}|https:\/\/[A-Za-z0-9._~!$&'()*+,;=:@%/?-]{1,500})$/;
const RESYNC_TIMEOUT_MS = 10_000;
const MAX_BACKOFF_MS = 60 * 60_000;

export const putAppProviderSchema = z.object({
  name: z.string().trim().min(1).max(120),
  icon: z.string().regex(ICON).nullable().optional(),
  provider: z.unknown(),
  state: z.enum(["running", "stopped"]),
  people: z.array(z.object({ sub: z.string().trim().min(1).max(255), name: z.string().trim().min(1).max(200).optional() }).strict()).max(1_000),
}).strict();
export type PutAppProviderBody = z.infer<typeof putAppProviderSchema>;

type ProviderRow = typeof schema.managedAppProviders.$inferSelect;
type PersonRow = typeof schema.managedAppProviderPeople.$inferSelect;
type StoredConfig = { api: "openai-chat"; base_url: string; models?: string[]; default_model?: string };
type StoredSecret = { key?: string; headers?: Record<string, string> };

export function appProviderEngineName(externalId: string): string {
  const match = APP_PROVIDER_ID.exec(externalId);
  if (!match) throw new ManagedServiceError(400, "invalid_app_provider_id", "An app provider id is market:<app id>");
  return APP_PROVIDER_PREFIX + match[1];
}

export const isAppProviderName = (name: string) => name.startsWith(APP_PROVIDER_PREFIX);

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const secretOf = (row: Pick<ProviderRow, "secret">): StoredSecret => row.secret ? JSON.parse(decrypt(row.secret)) as StoredSecret : {};
/** What a person's engine holds once it has taken the record's change: its revision and their pause. */
/** A person the app no longer admits, once their engine lost the provider. The row stays: their pick is remembered. */
const REMOVED = "removed";
/** Rows are compared at the time they were read (milliseconds, as JavaScript keeps it). */
const sameTime = (column: typeof schema.managedAppProviderPeople.updatedAt, value: Date) =>
  sql`date_trunc('milliseconds', ${column}) = ${value.toISOString()}::timestamptz`;
const target = (provider: Pick<ProviderRow, "revision">, person: Pick<PersonRow, "paused">) => `${provider.revision}/${person.paused}`;

/** The engine body of a record for one person: off while the app is stopped or the person paused it. */
export function appEngineBody(provider: ProviderRow, paused: boolean): EngineProviderBody {
  const config = provider.config as StoredConfig;
  const body = engineProviderBody(provider.engineName, { ...config, ...secretOf(provider), private_network: true });
  return { name: body.name, provider: { ...body.provider, disabled: provider.state === "stopped" || paused } };
}

// ── The platform API ─────────────────────────────────────────

function personView(row: { sub: string | null; paused: boolean; pick: string | null; picked: string | null; applied: string | null; wanted: boolean },
  provider: ProviderRow) {
  return { sub: row.sub, paused: row.paused, pending: row.applied !== target(provider, row) || !row.wanted, ...(row.picked ? { picked: row.picked } : {}) };
}

async function recordView(provider: ProviderRow) {
  const people = await db.select({
    sub: schema.users.externalSubject, paused: schema.managedAppProviderPeople.paused, pick: schema.managedAppProviderPeople.pick,
    picked: schema.managedAppProviderPeople.picked, applied: schema.managedAppProviderPeople.applied, wanted: schema.managedAppProviderPeople.wanted,
  }).from(schema.managedAppProviderPeople)
    .innerJoin(schema.users, eq(schema.users.id, schema.managedAppProviderPeople.userId))
    .where(and(eq(schema.managedAppProviderPeople.providerId, provider.id), eq(schema.managedAppProviderPeople.wanted, true)))
    .orderBy(asc(schema.users.externalSubject));
  const config = provider.config as StoredConfig;
  const secret = secretOf(provider);
  return {
    id: provider.externalId,
    engineName: provider.engineName,
    name: provider.name,
    icon: provider.icon,
    state: provider.state,
    revision: provider.revision,
    // The key and header values never leave Pointer.
    provider: { ...config, hasKey: Boolean(secret.key), headers: Object.keys(secret.headers ?? {}) },
    models: Array.isArray(provider.modelIds) ? provider.modelIds : null,
    modelsReadAt: provider.modelsReadAt?.toISOString() ?? null,
    people: people.map(row => personView(row, provider)),
    updatedAt: provider.updatedAt.toISOString(),
  };
}

export async function listAppProviders(principal: ManagementPrincipal) {
  const rows = await db.select().from(schema.managedAppProviders).where(and(
    eq(schema.managedAppProviders.integrationId, principal.integrationId!), isNull(schema.managedAppProviders.deletedAt),
  )).orderBy(asc(schema.managedAppProviders.externalId));
  return { providers: await Promise.all(rows.map(recordView)) };
}

async function liveRecord(principal: ManagementPrincipal, externalId: string) {
  appProviderEngineName(externalId);
  const [row] = await db.select().from(schema.managedAppProviders).where(and(
    eq(schema.managedAppProviders.integrationId, principal.integrationId!), eq(schema.managedAppProviders.externalId, externalId),
  )).limit(1);
  return row;
}

export async function appProviderView(principal: ManagementPrincipal, externalId: string) {
  const row = await liveRecord(principal, externalId);
  if (!row || row.deletedAt) throw new ManagedServiceError(404, "app_provider_not_found", "No app provider has this id");
  return recordView(row);
}

/**
 * Create or replace an app's provider record. It answers at once; each person whose engine must change is queued.
 * An identical PUT changes nothing and queues nobody. A person's pause and pick survive every PUT.
 */
export async function putAppProvider(principal: ManagementPrincipal, externalId: string, body: PutAppProviderBody) {
  const engineName = appProviderEngineName(externalId);
  const parsed = parseAppProvider(body.provider);
  if (!parsed.ok) throw new ManagedServiceError(400, "invalid_request", "The app provider is invalid", { details: { problems: parsed.problems } });
  const issuer = principal.actor?.issuer;
  if (!issuer) throw new ManagedServiceError(403, "actor_required", "An app provider is set by the platform's lifecycle actor");
  const entry = parsed.entry;
  const config: StoredConfig = {
    api: "openai-chat", base_url: entry.base_url,
    ...(entry.models ? { models: entry.models } : {}), ...(entry.default_model ? { default_model: entry.default_model } : {}),
  };
  const secret: StoredSecret = { ...(entry.key ? { key: entry.key } : {}), ...(entry.headers && Object.keys(entry.headers).length ? { headers: entry.headers } : {}) };
  // Everything the engines get, so a PUT that changes none of it queues nobody.
  const configHash = hash({ config, secret });
  const subjects = [...new Map(body.people.map(person => [person.sub, person])).values()];
  const userIds = new Set<string>();
  for (const person of subjects) userIds.add(await ensureExternalPerson(issuer, person.sub, person.name));

  const result = await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"app-provider:" + externalId}))`);
    const [existing] = await tx.select().from(schema.managedAppProviders).where(and(
      eq(schema.managedAppProviders.integrationId, principal.integrationId!), eq(schema.managedAppProviders.externalId, externalId),
    )).limit(1);
    const now = new Date();
    let provider: ProviderRow;
    let created = false;
    if (!existing) {
      const [row] = await tx.insert(schema.managedAppProviders).values({
        id: `app_${nanoid(16)}`, integrationId: principal.integrationId!, externalId, engineName, name: body.name, icon: body.icon ?? null,
        config, secret: Object.keys(secret).length ? encrypt(JSON.stringify(secret)) : null, configHash, state: body.state,
      }).returning();
      provider = row!;
      created = true;
    } else {
      const changed = existing.configHash !== configHash || existing.state !== body.state || existing.deletedAt !== null;
      const shown = existing.name !== body.name || existing.icon !== (body.icon ?? null);
      if (changed || shown) {
        const [row] = await tx.update(schema.managedAppProviders).set({
          name: body.name, icon: body.icon ?? null, updatedAt: now,
          ...(changed ? {
            config, secret: Object.keys(secret).length ? encrypt(JSON.stringify(secret)) : null, configHash, state: body.state,
            revision: existing.revision + 1, deletedAt: null,
            // A new address may list other models: read them again.
            ...(existing.configHash !== configHash ? { modelIds: null, modelsHash: null, modelsReadAt: null } : {}),
          } : {}),
        }).where(eq(schema.managedAppProviders.id, existing.id)).returning();
        provider = row!;
        created = existing.deletedAt !== null;
      } else provider = existing;
    }
    const revised = !existing || provider.revision !== existing.revision;
    const starting = jobsStarted && body.state === "running" && existing?.state !== "running";
    const people = await tx.select().from(schema.managedAppProviderPeople).where(eq(schema.managedAppProviderPeople.providerId, provider.id));
    const known = new Map(people.map(row => [row.userId, row]));
    const added = [...userIds].filter(id => !known.has(id));
    if (added.length) await tx.insert(schema.managedAppProviderPeople)
      .values(added.map(userId => ({ providerId: provider.id, userId, createdAt: now, updatedAt: now, nextAttemptAt: now })));
    const returning = people.filter(row => userIds.has(row.userId) && !row.wanted).map(row => row.userId);
    const leaving = people.filter(row => !userIds.has(row.userId) && row.wanted).map(row => row.userId);
    const staying = people.filter(row => userIds.has(row.userId) && row.wanted).map(row => row.userId);
    const queue = { attempts: 0, nextAttemptAt: now, updatedAt: now };
    if (returning.length) await tx.update(schema.managedAppProviderPeople).set({ wanted: true, applied: null, ...queue })
      .where(and(eq(schema.managedAppProviderPeople.providerId, provider.id), inArray(schema.managedAppProviderPeople.userId, returning)));
    if (leaving.length) await tx.update(schema.managedAppProviderPeople).set({ wanted: false, ...queue })
      .where(and(eq(schema.managedAppProviderPeople.providerId, provider.id), inArray(schema.managedAppProviderPeople.userId, leaving)));
    // A change of the record reaches the people who keep it without waiting out a back-off. An app that was started
    // gets a moment to answer first: an engine that asks it too early does not ask again for 30 s. Its first answer
    // makes these people due (`refreshAppModels`).
    if (revised && staying.length) await tx.update(schema.managedAppProviderPeople)
      .set(starting ? { ...queue, nextAttemptAt: new Date(now.getTime() + ENGINE_PAUSE_MS) } : queue)
      .where(and(eq(schema.managedAppProviderPeople.providerId, provider.id), inArray(schema.managedAppProviderPeople.userId, staying)));
    const queued = revised ? userIds.size + leaving.length : added.length + returning.length + leaving.length;
    return { provider, created, queued, starting, people: userIds.size };
  });
  // A lifecycle PUT can mean an update or a restart at the same address: read its models now even when the record
  // matches, and again until the app answers.
  if (result.provider.state === "running") {
    startAfresh(result.provider.id);
    watchAppStart(result.provider, { readNow: true });
  } else stopWatching(result.provider.id);
  await auditManagementAction({
    principal, action: "app_provider.put", targetType: "app_provider", targetId: externalId,
    newState: { state: result.provider.state, revision: result.provider.revision, people: result.people, queued: result.queued },
    outcome: "success",
  }).catch(() => console.error("[audit] Failed to append the app provider audit"));
  if (result.queued) kickAppProviderQueue();
  if (result.starting) kickAppProviderQueueIn(ENGINE_PAUSE_MS);
  return { status: result.created ? 201 : 200, response: await recordView(result.provider) };
}

/** Remove an app's provider from everyone's engine. The record stays as a tombstone, so an engine that still holds it
 *  (one restored from a backup) loses it at its next start. Deleting a record that is gone answers 200. */
export async function deleteAppProvider(principal: ManagementPrincipal, externalId: string) {
  appProviderEngineName(externalId);
  const removed = await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"app-provider:" + externalId}))`);
    const [existing] = await tx.select().from(schema.managedAppProviders).where(and(
      eq(schema.managedAppProviders.integrationId, principal.integrationId!), eq(schema.managedAppProviders.externalId, externalId),
    )).limit(1);
    if (!existing || existing.deletedAt) return undefined;
    const now = new Date();
    await tx.update(schema.managedAppProviders).set({ deletedAt: now, updatedAt: now, revision: existing.revision + 1 })
      .where(eq(schema.managedAppProviders.id, existing.id));
    await tx.update(schema.managedAppProviderPeople).set({ wanted: false, attempts: 0, nextAttemptAt: now, updatedAt: now })
      .where(eq(schema.managedAppProviderPeople.providerId, existing.id));
    return existing.id;
  });
  if (removed) { stopWatching(removed); startAfresh(removed); }
  await auditManagementAction({
    principal, action: "app_provider.delete", targetType: "app_provider", targetId: externalId,
    newState: { removed: Boolean(removed) }, outcome: "success",
  }).catch(() => console.error("[audit] Failed to append the app provider audit"));
  if (removed) kickAppProviderQueue();
  return { id: externalId, deleted: true };
}

// ── A person's engine ────────────────────────────────────────

type OwnerRow = { provider: ProviderRow; person: PersonRow };

async function ownerRows(owner: string): Promise<OwnerRow[]> {
  return db.select({ provider: schema.managedAppProviders, person: schema.managedAppProviderPeople })
    .from(schema.managedAppProviderPeople)
    .innerJoin(schema.managedAppProviders, eq(schema.managedAppProviders.id, schema.managedAppProviderPeople.providerId))
    .where(eq(schema.managedAppProviderPeople.userId, owner));
}

const wanted = (row: OwnerRow) => row.person.wanted && !row.provider.deletedAt;

async function engineCall(engine: EngineProcess, path: string, method: string, body?: object) {
  const response = await engine.management(path, { method,
    ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  await response.body?.cancel();
  return response;
}

/**
 * Put an owner's engine in line with their app providers: add or change what they are given (`force`: these names
 * are written even when the engine's row looks right, as after a change of key), and delete every `app-*` this table
 * knows (deleted records included) that is not theirs. A name the table does not know is left alone. A name the
 * engine refuses is left as it is and returned in `failed` with why; the other names still go ahead.
 */
async function reconcileEngine(engine: EngineProcess, rows: readonly OwnerRow[], force: ReadonlySet<string> = new Set()) {
  let engineRows = await engineProviders(engine);
  const failed = new Map<string, unknown>();
  const present = () => new Map(engineRows.map(row => [row.name, row]));
  const mine = new Map(rows.filter(wanted).map(row => [row.provider.engineName, row]));
  const known = new Set((await db.select({ name: schema.managedAppProviders.engineName }).from(schema.managedAppProviders)).map(row => row.name));
  for (const name of [...present().keys()].filter(name => known.has(name) && !mine.has(name))) {
    try {
      if (!present().get(name)!.disabled) await releaseDefault(engine, name, engineRows);
      const response = await engineCall(engine, `/api/providers?name=${encodeURIComponent(name)}`, "DELETE");
      if (!response.ok && response.status !== 404) throw new Error(`The engine kept ${name} (${response.status})`);
    } catch (error) { failed.set(name, error); }
    engineRows = await engineProviders(engine);
  }
  for (const [name, row] of mine) {
    const body = appEngineBody(row.provider, row.person.paused);
    const current = present().get(name);
    const differs = !current || Boolean(current.disabled) !== Boolean(body.provider.disabled) || current.baseUrl !== body.provider.baseUrl
      || Boolean(current.hasApiKey) !== Boolean(body.provider.apiKey);
    if (!differs && !force.has(name)) continue;
    try {
      if (current && !current.disabled && body.provider.disabled) await releaseDefault(engine, name, engineRows);
      const response = await engineCall(engine, "/api/providers", "POST", body);
      if (!response.ok) throw new Error(`The engine refused ${name} (${response.status})`);
    } catch (error) { failed.set(name, error); }
    engineRows = await engineProviders(engine);
  }
  return { engineRows, failed };
}

/**
 * One change of a person's app providers at a time: the queue's turn and a pause read the person's rows and write
 * their engine, so the second waits for the first (else a queue turn that read the rows before a pause would turn the
 * provider back on in the engine). The engine pool never waits for a slot, so holding this while asking it for the
 * person's engine cannot deadlock. One server process serves the box.
 */
const ownerTurns = new Map<string, Promise<unknown>>();
async function ownerTurn<T>(owner: string, work: () => Promise<T>): Promise<T> {
  const mine = (ownerTurns.get(owner) ?? Promise.resolve()).then(work);
  const tail = mine.catch(() => undefined);
  ownerTurns.set(owner, tail);
  try { return await mine; }
  finally { if (ownerTurns.get(owner) === tail) ownerTurns.delete(owner); }
}

/**
 * What an owner's turn left for later: names whose record the engine refused, and names whose record it took but whose
 * models it could not read (the app did not answer it, or it still waits after an earlier failure).
 */
type TurnOutcome = { refused: string[]; unread: string[] };

/** How long an engine does not ask an app again after a read that failed (OpenCodex's own pause). */
const ENGINE_PAUSE_MS = 30_000;
/** When a person's engine asks an app again after a read that failed, by person and provider name. */
const engineAsksAgain = new Map<string, number>();
const askKey = (owner: string, engineName: string) => `${owner}/${engineName}`;
/** An engine had no models to give by `at`. During an earlier pause it did not ask the app, so that pause's end stays. */
function noteUnread(owner: string, engineName: string, at = Date.now()) {
  const key = askKey(owner, engineName);
  if ((engineAsksAgain.get(key) ?? 0) <= at) engineAsksAgain.set(key, at + ENGINE_PAUSE_MS + 500);
}

/** Ask a provider's engine row to read its app's models now. True when the engine has read them (or never does). */
async function refreshEngineModels(engine: EngineProcess, name: string): Promise<boolean> {
  const response = await engine.management("/api/model-discovery/refresh", { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify({ provider: name }) });
  if (!response.ok) { await response.body?.cancel(); return false; }
  // The engine answers 200 for a read that failed as well, also while it waits 30 s after a failure. A record with
  // its own fixed list has nothing to read (`applicable: false`).
  const answer = await response.json() as { applicable?: unknown; discovery?: { status?: unknown } } | null;
  return answer?.applicable === false || answer?.discovery?.status === "ok";
}

/** Every engine start puts the owner's app providers right (the queue then marks what it did). */
onEngineStart(async (engine, owner) => {
  const rows = await ownerRows(owner);
  if (!rows.length) return;
  const result = await reconcileEngine(engine, rows).catch(() => undefined);
  if (!result || result.failed.size) console.log("[pointer] App providers could not all be checked at an engine start; the queue tries again");
});

/** What an owner's job does in their engine, and what the catalog step needs to know afterwards. */
export type AppProviderRunner = {
  run: (owner: string, action: (engine: EngineProcess) => Promise<Response>) => Promise<Response>;
  /** `onRead` is called once the sync has read the engine; the rest of it needs none. */
  sync: (owner: string, onRead: () => void) => Promise<unknown>;
};
const defaultRunner: AppProviderRunner = {
  run: (owner, action) => enginePool.run(owner, initialEngineConfig, action),
  sync: (owner, onRead) => syncEngineCatalog(owner, false, onRead),
};

/** Whether a row needs its owner's engine: a change not taken yet, a removal, or models to read again. */
const needsWork = (row: OwnerRow) => wanted(row)
  ? row.person.applied !== target(row.provider, row.person) || row.person.refreshModels
  : row.person.applied !== REMOVED;

/** Apply due provider changes for one person, joining their queue turn before reading their model inventory. */
export function processAppProviderOwner(owner: string, runner: AppProviderRunner = defaultRunner) {
  return ownerTurn(owner, async () => {
    const rows = await ownerRows(owner);
    const now = new Date();
    const work = rows.filter(row => needsWork(row) && row.person.nextAttemptAt <= now);
    if (!work.length) return true;
    // Only the rows that failed wait. Do not postpone a change received during this turn.
    const backOff = async (failed: OwnerRow[], from = Date.now()) => {
      const attempts = Math.max(0, ...failed.map(row => row.person.attempts)) + 1;
      const wait = Math.max(0, from + Math.min(30_000 * 2 ** (attempts - 1), MAX_BACKOFF_MS) - Date.now());
      for (const row of failed) {
        await db.update(schema.managedAppProviderPeople).set({ attempts, nextAttemptAt: new Date(Date.now() + wait) })
          .where(and(eq(schema.managedAppProviderPeople.userId, owner), eq(schema.managedAppProviderPeople.providerId, row.provider.id),
            sameTime(schema.managedAppProviderPeople.updatedAt, row.person.updatedAt),
            sql`(select revision from managed_app_providers where id = ${row.provider.id}) = ${row.provider.revision}`));
      }
      kickAppProviderQueueIn(wait);
      return `${Math.round(wait / 1000)} s`;
    };
    try {
      const { refused, unread } = await processOwner(owner, runner, rows, work);
      // A read that failed is tried again when the engine asks again, however long the rest of this turn took.
      const pausedSince = (names: readonly string[]) =>
        Math.max(...names.map(name => engineAsksAgain.get(askKey(owner, name)) ?? Date.now() + ENGINE_PAUSE_MS)) - ENGINE_PAUSE_MS;
      const named = (names: readonly string[]) => work.filter(row => names.includes(row.provider.engineName));
      if (refused.length) console.log(`[pointer] A person's engine refused ${refused.join(", ")}; retrying those in ${await backOff(named(refused))}`);
      if (unread.length) console.log(`[pointer] A person's engine could not read the models of ${unread.join(", ")}; retrying those in ${await backOff(named(unread), pausedSince(unread))}`);
      return !refused.length && !unread.length;
    } catch (error) {
      console.log(`[pointer] App providers could not reach a person's engine (${error instanceof Error ? error.name : "error"}); retrying in ${await backOff(work)}`);
      return false;
    }
  });
}

/** Test model includes changes from any app update whose model list is already being read. */
export async function prepareAppProviderModels(owner: string) {
  if (appModelReads.size) {
    const rows = await ownerRows(owner);
    await Promise.allSettled(rows.filter(wanted).map(row => appModelReads.get(row.provider.id)));
  }
  await processAppProviderOwner(owner);
}

async function processOwner(owner: string, runner: AppProviderRunner, rows: OwnerRow[], work: OwnerRow[]): Promise<TurnOutcome> {
  const fresh = new Set(rows.filter(row => wanted(row) && (row.person.pick === null || row.person.pick === "pending")).map(row => row.provider.engineName));
  const decided = new Map<string, "pending" | "none">();
  let refused: string[] = [];
  const unread: string[] = [];
  const read: OwnerRow[] = [];
  // Taken now: when the app starts again while the engine works, what this turn finds says nothing about that start.
  const vain = new Map(work.map(row => [row.provider.id, vainOf(row.provider.id)]));
  let synced: Promise<unknown> | undefined;
  const response = await runner.run(owner, async engine => {
    const offer = await engineOffer(engine);
    const before = await usableConnections(engine, await engineProviders(engine), offer);
    // Whether the person had a working provider when they were first given this one: another app's counts, one given
    // in the same pass does not (two apps installed together are one choice, made once).
    for (const row of rows.filter(row => wanted(row) && row.person.pick === null)) {
      const other = [...before].some(([name, ok]) => ok && name !== row.provider.engineName && !fresh.has(name));
      decided.set(row.provider.engineName, other ? "none" : "pending");
    }
    const force = new Set(work.filter(row => wanted(row) && row.person.applied !== target(row.provider, row.person)).map(row => row.provider.engineName));
    const { engineRows, failed } = await reconcileEngine(engine, rows, force);
    refused = [...failed.keys()];
    for (const row of work.filter(row => wanted(row) && row.person.refreshModels && row.provider.state === "running" && !row.person.paused
      && !failed.has(row.provider.engineName))) {
      // The engine keeps a provider's model list for minutes: the app listed new ones, so it reads them now.
      const name = row.provider.engineName;
      if (await refreshEngineModels(engine, name).catch(() => false)) { read.push(row); engineAsksAgain.delete(askKey(owner, name)); }
      else { unread.push(name); noteUnread(owner, name); }
    }
    const after = await usableConnections(engine, engineRows, offer);
    // While this engine is held: another one, started for the sync alone, would have to read the apps again. Held only
    // until the sync has read it: the catalog rebuild after that takes seconds, and others need the slot.
    await new Promise<void>((resolve, reject) => { synced = runner.sync(owner, resolve); synced.then(() => resolve(), reject); });
    return Response.json({ usable: [...after].filter(([, ok]) => ok).map(([name]) => name) });
  });
  const usable = new Set(((await response.json()) as { usable: string[] }).usable);
  await synced;
  // The engine read the app's list and still offers none of it: asking again would wake it for nothing.
  for (const row of read) {
    if (await catalogHasModels(owner, row.provider.engineName)) vain.get(row.provider.id)?.delete(owner);
    else vain.get(row.provider.id)?.set(owner, vainKey(row.provider));
  }
  const picks = await pickModels(owner, rows, decided, usable, fresh);
  for (const row of work.filter(row => !refused.includes(row.provider.engineName))) {
    const pick = picks.get(row.provider.engineName);
    // Marked only when neither the record nor the person's row changed while the engine worked.
    const unchanged = and(
      eq(schema.managedAppProviderPeople.providerId, row.provider.id), eq(schema.managedAppProviderPeople.userId, owner),
      sameTime(schema.managedAppProviderPeople.updatedAt, row.person.updatedAt),
      sql`(select revision from managed_app_providers where id = ${row.provider.id}) = ${row.provider.revision}`,
    );
    // The engine took the record even when the app's models are still to be read: a retry then only reads. That row
    // keeps its time, by which the back-off finds it.
    await db.update(schema.managedAppProviderPeople).set({
      applied: wanted(row) ? target(row.provider, row.person) : REMOVED,
      ...(unread.includes(row.provider.engineName) ? {} : { refreshModels: false, attempts: 0, updatedAt: new Date() }),
      ...(pick ? { pick: pick.pick, ...(pick.picked ? { picked: pick.picked } : {}) } : {}),
    }).where(unchanged);
  }
  for (const row of rows.filter(row => !work.includes(row))) {
    const pick = picks.get(row.provider.engineName);
    if (pick) await db.update(schema.managedAppProviderPeople).set({ pick: pick.pick, ...(pick.picked ? { picked: pick.picked } : {}), updatedAt: new Date() })
      .where(and(eq(schema.managedAppProviderPeople.providerId, row.provider.id), eq(schema.managedAppProviderPeople.userId, owner),
        sameTime(schema.managedAppProviderPeople.updatedAt, row.person.updatedAt)));
  }
  return { refused, unread };
}

// ── The pick ─────────────────────────────────────────────────

/** An app's chat models in its own order: an id naming an embedding model is skipped. */
export function pickOrder(appOrder: readonly string[] | null, accountModels: readonly { id: string; raw: unknown }[]): string[] {
  const kinds = new Map(accountModels.map(row => [row.id, storedModelKind(row.raw)]));
  const order = [...(appOrder ?? []).filter(id => kinds.has(id)), ...accountModels.map(row => row.id).filter(id => !(appOrder ?? []).includes(id))];
  return order.filter(id => !/embed/i.test(id) && kinds.get(id) === "chat");
}

/**
 * For a person who had no working provider: once an app provider of theirs is running with models, its first chat
 * model becomes the first entry of their default group, once. If by then they have another working provider, or
 * their default group serves something, they chose for themselves and nothing is picked.
 */
async function pickModels(owner: string, rows: readonly OwnerRow[], decided: ReadonlyMap<string, "pending" | "none">,
  usable: ReadonlySet<string>, fresh: ReadonlySet<string>) {
  const picks = new Map<string, { pick: "pending" | "none" | "done"; picked?: string }>();
  for (const row of rows.filter(wanted)) {
    const name = row.provider.engineName;
    const pick = (row.person.pick ?? decided.get(name)) as "pending" | "none" | "done" | undefined;
    if (pick !== "pending") { if (pick && pick !== row.person.pick) picks.set(name, { pick }); continue; }
    const [group] = await db.select({ id: schema.modelGroups.id }).from(schema.modelGroups)
      .where(and(eq(schema.modelGroups.userId, owner), eq(schema.modelGroups.isDefault, true))).limit(1);
    const other = [...usable].some(other => other !== name && !fresh.has(other))
      || [...picks.values()].some(value => value.pick === "done");
    if (!group || other || (await liveGroupEntries(owner, [group.id])).size) { picks.set(name, { pick: "none" }); continue; }
    if (row.provider.state !== "running" || row.person.paused || !usable.has(name)) { if (pick !== row.person.pick) picks.set(name, { pick }); continue; }
    const choice = await firstChatRoute(owner, name, Array.isArray(row.provider.modelIds) ? row.provider.modelIds as string[] : null);
    if (!choice) { if (pick !== row.person.pick) picks.set(name, { pick }); continue; }
    const added = await addGroupEntry(owner, group.id, choice.input, { first: true });
    if ("entry" in added) picks.set(name, { pick: "done", picked: choice.model });
    else {
      console.log(`[pointer] A model of ${name} could not be picked (${"code" in added ? added.code : added.error}); the next sync tries again`);
      if (pick !== row.person.pick) picks.set(name, { pick });
    }
  }
  return picks;
}

/** The first chat model an app provider serves the owner, in the app's order, with the catalog entity its route has. */
async function firstChatRoute(owner: string, engineName: string, appOrder: string[] | null) {
  const [account] = await db.select({ id: schema.providerAccounts.id }).from(schema.providerAccounts).where(and(
    eq(schema.providerAccounts.userId, owner), eq(schema.providerAccounts.engineProvider, engineName), eq(schema.providerAccounts.status, "active"),
  )).limit(1);
  if (!account) return undefined;
  const [active] = await db.select({ id: schema.catalogGenerations.id }).from(schema.catalogGenerations)
    .where(eq(schema.catalogGenerations.state, "active")).limit(1);
  if (!active) return undefined;
  const models = await db.select({ key: schema.providerModels.id, id: schema.providerModels.providerModelId, raw: schema.providerModels.rawMetadata,
    entity: schema.catalogGenerationProviderRoutes.entityId })
    .from(schema.providerAccountModels)
    .innerJoin(schema.providerModels, eq(schema.providerModels.id, schema.providerAccountModels.providerModelId))
    .innerJoin(schema.catalogGenerationProviderRoutes, and(
      eq(schema.catalogGenerationProviderRoutes.providerModelId, schema.providerModels.id),
      eq(schema.catalogGenerationProviderRoutes.generationId, active.id),
    ))
    .where(eq(schema.providerAccountModels.providerAccountId, account.id))
    .orderBy(asc(schema.providerModels.providerModelId));
  const [model] = pickOrder(appOrder, models);
  const row = models.find(candidate => candidate.id === model);
  if (!row) return undefined;
  return { model: row.id, input: { catalogEntityId: row.entity, providerModelKey: row.key, providerAccountId: account.id } };
}

// ── The queue ────────────────────────────────────────────────

/** Owners with work that is due, oldest first. */
async function dueOwners(): Promise<string[]> {
  const rows = await db.execute<{ user_id: string }>(sql`
    select p.user_id from managed_app_provider_people p
      join managed_app_providers a on a.id = p.provider_id
     where p.next_attempt_at <= now()
       and case when p.wanted and a.deleted_at is null
                then p.refresh_models or p.applied is distinct from (a.revision::text || '/' || p.paused::text)
                else p.applied is distinct from 'removed' end
     group by p.user_id order by min(p.next_attempt_at)`);
  return [...rows].map(row => row.user_id);
}

/** Work the queue once: one owner at a time; an owner whose engine fails waits (30 s, doubling, at most an hour). */
export async function runAppProviderQueue(runner: AppProviderRunner = defaultRunner) {
  let failed = 0;
  for (const owner of await dueOwners()) {
    if (!await processAppProviderOwner(owner, runner)) failed++;
  }
  return { failed };
}

let queueRun: Promise<void> | undefined;
let queueAgain = false;
/** Whether the background jobs run (the server starts them; tests run the passes themselves). */
let jobsStarted = false;
/** Start a queue pass now, or once more after the one running. */
export function kickAppProviderQueue() {
  if (!jobsStarted) return;
  if (queueRun) { queueAgain = true; return; }
  queueRun = (async () => {
    do { queueAgain = false; await runAppProviderQueue().catch(() => console.log("[pointer] The app provider queue could not run")); } while (queueAgain);
  })().finally(() => { queueRun = undefined; });
}
/** A queue pass when a back-off is over, so a wait of 30 s does not become a minute (the 30 s round takes the longer ones). */
function kickAppProviderQueueIn(ms: number) {
  if (jobsStarted && ms <= 60_000) setTimeout(kickAppProviderQueue, ms + 50).unref?.();
}
/** Wait for the running queue pass (tests). */
export const appProviderQueueIdle = () => queueRun ?? Promise.resolve();

// ── Models that arrive later ─────────────────────────────────

/** The app's own model list (`GET <base_url>/models`), in its order, or undefined when it does not answer. */
async function readAppModels(provider: ProviderRow): Promise<string[] | undefined> {
  const config = provider.config as StoredConfig;
  const secret = secretOf(provider);
  try {
    const response = await fetch(`${config.base_url.replace(/\/+$/, "")}/models`, {
      headers: { accept: "application/json", ...(secret.headers ?? {}), ...(secret.key ? { authorization: `Bearer ${secret.key}` } : {}) },
      redirect: "error", signal: AbortSignal.timeout(RESYNC_TIMEOUT_MS),
    });
    if (!response.ok) { await response.body?.cancel(); return undefined; }
    const value = await response.json() as { data?: unknown };
    if (!Array.isArray(value?.data)) return undefined;
    const ids = value.data.map(row => (row as { id?: unknown })?.id).filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 300);
    return [...new Set(ids)].slice(0, 1_000);
  } catch { return undefined; }
}

/** `changed`: people were asked to take the list again. `answered`: the app gave its list. */
type AppModelsRead = { answered: boolean; changed: boolean };
const appModelReads = new Map<string, Promise<AppModelsRead>>();
/**
 * Apps whose last read was answered. The first answer after a read that failed, after a start of the app (a PUT) or of
 * Pointer makes the refreshes that wait for the app due.
 */
const answering = new Set<string>();

/**
 * People whose engine read an app's list and still offered none of its models, by provider and person, with the list
 * they were asked for. They are not asked again until the list or the record changes, the app starts again (a PUT) or
 * Pointer does.
 */
const askedInVain = new Map<string, Map<string, string>>();
const vainKey = (provider: Pick<ProviderRow, "revision" | "modelsHash">) => `${provider.revision}/${provider.modelsHash}`;
function vainOf(providerId: string) {
  let people = askedInVain.get(providerId);
  if (!people) askedInVain.set(providerId, people = new Map());
  return people;
}
/** The app starts again or goes: nothing found out about it before counts. */
const startAfresh = (providerId: string) => { askedInVain.delete(providerId); answering.delete(providerId); };

/** Whether a person's catalog holds any model of one of their engine's providers. */
async function catalogHasModels(owner: string, engineName: string) {
  const [row] = await db.select({ id: schema.providerAccountModels.id }).from(schema.providerAccountModels)
    .innerJoin(schema.providerAccounts, eq(schema.providerAccounts.id, schema.providerAccountModels.providerAccountId))
    .where(and(eq(schema.providerAccounts.userId, owner), eq(schema.providerAccounts.engineProvider, engineName))).limit(1);
  return Boolean(row);
}

/** Lifecycle and periodic reads of one endpoint finish in order, including after a same-address update. */
function refreshAppModels(provider: ProviderRow): Promise<AppModelsRead> {
  const previous = appModelReads.get(provider.id);
  const read = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(async () => {
    const ids = await readAppModels(provider);
    if (!ids) { answering.delete(provider.id); return { answered: false, changed: false }; }
    const cameBack = !answering.has(provider.id);
    answering.add(provider.id);
    const modelsHash = hash([...ids].sort());
    const now = new Date();
    const people = schema.managedAppProviderPeople;
    const due = { attempts: 0, nextAttemptAt: now, updatedAt: now };
    const outcome = await db.transaction(async tx => {
      // Read the current hash under the row lock: an earlier scan may have changed it without a new revision.
      const [current] = await tx.select({ modelsHash: schema.managedAppProviders.modelsHash }).from(schema.managedAppProviders)
        .where(and(eq(schema.managedAppProviders.id, provider.id), eq(schema.managedAppProviders.revision, provider.revision)))
        .for("update");
      if (!current) return { changed: false, queued: false, next: 0 };
      const changed = modelsHash !== current.modelsHash;
      await tx.update(schema.managedAppProviders).set({ modelIds: ids, modelsHash, modelsReadAt: now })
        .where(eq(schema.managedAppProviders.id, provider.id));
      const mine = and(eq(people.providerId, provider.id), eq(people.wanted, true));
      // A person whose engine still pauses is due when the pause ends: until then it would not ask the app.
      const queued = async () => {
        let next = 0;
        for (const { userId } of await tx.select({ userId: people.userId }).from(people).where(and(mine, sameTime(people.updatedAt, now)))) {
          const again = engineAsksAgain.get(askKey(userId, provider.engineName)) ?? 0;
          if (again <= Date.now()) continue;
          await tx.update(people).set({ nextAttemptAt: new Date(again) }).where(and(mine, eq(people.userId, userId)));
          next = next ? Math.min(next, again) : again;
        }
        return next;
      };
      if (changed) {
        await tx.update(people).set({ refreshModels: true, ...due }).where(mine);
        return { changed, queued: true, next: await queued() };
      }
      // The app did not answer (or was not asked yet) and now does: a refresh that failed meanwhile, or a start that
      // waits for this answer, need not wait out its time. (Only then: an app its engine never gets to read keeps the
      // back-off instead of waking the engine at every read.)
      const waiting = cameBack ? await tx.update(people).set(due)
        .where(and(mine, sql`(${people.refreshModels} and ${people.applied} = ${String(provider.revision)}::text || '/' || ${people.paused}::text
          or ${people.attempts} = 0 and ${people.applied} is distinct from ${String(provider.revision)}::text || '/' || ${people.paused}::text)`))
        .returning({ userId: people.userId }) : [];
      // The list is the one Pointer knew, but these people are without the app's models: their engine asked the app
      // while it did not answer (a start, a restart of the box) and was given none.
      const vain = vainOf(provider.id);
      const none = ids.length ? (await tx.select({ userId: people.userId }).from(people).where(and(
        mine, eq(people.paused, false), eq(people.refreshModels, false),
        sql`not exists (select 1 from ${schema.providerAccountModels} pam
          join ${schema.providerAccounts} pa on pa.id = pam.provider_account_id
          where pa.user_id = ${people.userId} and pa.engine_provider = ${provider.engineName})`,
      ))).map(row => row.userId) : [];
      const without = none.filter(userId => vain.get(userId) !== vainKey({ revision: provider.revision, modelsHash }));
      // Who has models again is asked again when they are lost again.
      for (const userId of [...vain.keys()]) if (ids.length && !none.includes(userId)) vain.delete(userId);
      if (without.length) await tx.update(people).set({ refreshModels: true, ...due }).where(and(mine, inArray(people.userId, without)));
      return { changed, queued: waiting.length + without.length > 0, next: await queued() };
    });
    if (outcome.queued) kickAppProviderQueue();
    if (outcome.next) kickAppProviderQueueIn(Math.max(0, outcome.next - Date.now()));
    return { answered: true, changed: outcome.changed };
  }).finally(() => { if (appModelReads.get(provider.id) === read) appModelReads.delete(provider.id); });
  appModelReads.set(provider.id, read);
  return read;
}

/**
 * Read each running app's model list (no engine). A changed list queues the catalog sync for each person who
 * has the provider, and an unchanged one for those whose catalog has none of its models. An app that does not answer
 * changes nothing.
 */
export async function resyncAppProviderModels() {
  let changed = 0;
  const providers = await runningProviders();
  for (const provider of providers) {
    if ((await refreshAppModels(provider)).changed) changed++;
  }
  return { read: providers.length, changed };
}

const runningProviders = () => db.select().from(schema.managedAppProviders).where(and(
  isNull(schema.managedAppProviders.deletedAt), eq(schema.managedAppProviders.state, "running"),
));

// ── An app that was just started ─────────────────────────────

/** When an app that does not answer yet is read again: seconds after its start, then at an even pace until the end. */
export type StartReads = { afterMs: readonly number[]; everyMs: number; untilMs: number };
const START_READS: StartReads = { afterMs: [2_000, 5_000, 10_000, 20_000, 30_000], everyMs: 30_000, untilMs: 10 * 60_000 };
let startReads = START_READS;

/** One watch per app: ended by calling it. */
const watches = new Map<string, () => void>();
const stopWatching = (providerId: string) => watches.get(providerId)?.();

/**
 * Read a running app's list until it answers once, or for 10 minutes (the 5-minute round goes on after that). A new
 * watch replaces the app's old one; it ends by itself when the app is stopped, removed or its record changes.
 */
function watchAppStart(provider: ProviderRow, options: { readNow?: boolean } = {}) {
  if (!jobsStarted) return;
  stopWatching(provider.id);
  const { afterMs, everyMs, untilMs } = startReads;
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ended = false;
  const end = () => {
    ended = true;
    clearTimeout(timer);
    if (watches.get(provider.id) === end) watches.delete(provider.id);
  };
  watches.set(provider.id, end);
  const readAgain = async () => {
    const [current] = await db.select().from(schema.managedAppProviders).where(eq(schema.managedAppProviders.id, provider.id)).limit(1);
    if (ended) return;
    if (!current || current.deletedAt || current.state !== "running" || current.revision !== provider.revision) return end();
    if ((await refreshAppModels(current)).answered) end();
  };
  const next = () => {
    if (ended) return;
    const passed = Date.now() - started;
    const last = afterMs.at(-1) ?? 0;
    const at = afterMs.find(ms => ms > passed) ?? last + (Math.floor((passed - last) / everyMs) + 1) * everyMs;
    if (at > untilMs) return end();
    timer = setTimeout(turn, at - passed);
    timer.unref?.();
  };
  const after = (read: Promise<void>) => { void read.catch(() => console.log("[pointer] An app's model list could not be read")).finally(next); };
  const turn = () => after(readAgain());
  // Started at once, so what waits for this app's models (Test model) finds the read under way.
  if (options.readNow) after(refreshAppModels(provider).then(read => { if (read.answered) end(); }));
  else next();
}

/** A catalog sync that found none of a running app's models: the app may still be starting. */
async function watchAppsWithoutModels(owner: string, engineNames: readonly string[], listed: number) {
  if (!jobsStarted) return;
  const rows = (await ownerRows(owner)).filter(row => wanted(row) && row.provider.state === "running" && !row.person.paused
    && engineNames.includes(row.provider.engineName));
  for (const row of rows) {
    // An app that is known to have no models answered; any other was asked while it did not.
    if (!Array.isArray(row.provider.modelIds) || row.provider.modelIds.length) noteUnread(owner, row.provider.engineName, listed);
    if (!watches.has(row.provider.id)) watchAppStart(row.provider);
  }
}
onCatalogSync((owner, empty, listed) => {
  const names = empty.filter(isAppProviderName);
  if (names.length) void watchAppsWithoutModels(owner, names, listed).catch(() => console.log("[pointer] App model lists could not be read"));
});

// ── What a person may do ─────────────────────────────────────

/** Pause or resume one of the person's app providers; their engine takes it at once. False when it is not theirs. */
export function pauseAppProvider(engine: EngineProcess, owner: string, engineName: string, paused: boolean): Promise<boolean> {
  return ownerTurn(owner, async () => {
    const rows = await ownerRows(owner);
    const row = rows.filter(wanted).find(candidate => candidate.provider.engineName === engineName);
    if (!row) return false;
    const [person] = await db.update(schema.managedAppProviderPeople).set({ paused, updatedAt: new Date() })
      .where(and(eq(schema.managedAppProviderPeople.providerId, row.provider.id), eq(schema.managedAppProviderPeople.userId, owner))).returning();
    const { failed } = await reconcileEngine(engine, rows.map(candidate => candidate === row ? { ...row, person: person! } : candidate), new Set([engineName]));
    // Another name the engine refused is the queue's to retry (its row is not done); this one is the person's answer.
    if (failed.has(engineName)) { kickAppProviderQueue(); throw failed.get(engineName); }
    await db.update(schema.managedAppProviderPeople).set({ applied: target(row.provider, person!) })
      .where(and(eq(schema.managedAppProviderPeople.providerId, row.provider.id), eq(schema.managedAppProviderPeople.userId, owner),
        sameTime(schema.managedAppProviderPeople.updatedAt, person!.updatedAt)));
    return true;
  });
}

/** Background jobs: the queue every 30 s (retries), the model lists every 5 minutes, and at once until each app answers. */
export function startAppProviderJobs(reads: StartReads = START_READS) {
  jobsStarted = true;
  startReads = reads;
  kickAppProviderQueue();
  void runningProviders().then(providers => { for (const provider of providers) if (!watches.has(provider.id)) watchAppStart(provider, { readNow: true }); })
    .catch(() => console.log("[pointer] App model lists could not be read"));
  const queue = setInterval(kickAppProviderQueue, 30_000);
  const resync = setInterval(() => { void resyncAppProviderModels().catch(() => console.log("[pointer] App model lists could not be read")); }, 5 * 60_000);
  queue.unref?.(); resync.unref?.();
  return () => {
    jobsStarted = false;
    clearInterval(queue); clearInterval(resync);
    for (const end of [...watches.values()]) end();
  };
}

export type { EngineProvider };
