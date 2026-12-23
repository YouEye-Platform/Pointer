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
import { syncEngineCatalog } from "./engine-catalog";
import { engineOffer, engineProviders, releaseDefault, usableConnections, type EngineProvider } from "./engine-connections";
import { ManagedServiceError } from "./managed-contracts";
import { auditManagementAction } from "./management-audit";
import { storedModelKind } from "./model-kind";

/**
 * App providers: a Market app that serves AI models (an OpenAI-compatible API) is a provider in the YouEye AI of
 * everyone the app admits. The platform (the Control Panel) PUTs one record per app with the people it admits;
 * Pointer adds it to each person's engine as `app-<appId>`, one person at a time in the background, and keeps it there:
 * every engine start puts it right, and every 5 minutes the app's own model list is read so models the app gets later
 * (Ollama pulls them after it starts) reach the catalogs. A person may pause it but not change or remove it: it goes
 * with the app. A person who had no working provider when they first got one gets one of its models picked for them.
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
    // A change of the record reaches the people who keep it without waiting out a back-off.
    if (revised && staying.length) await tx.update(schema.managedAppProviderPeople).set(queue)
      .where(and(eq(schema.managedAppProviderPeople.providerId, provider.id), inArray(schema.managedAppProviderPeople.userId, staying)));
    const queued = revised ? userIds.size + leaving.length : added.length + returning.length + leaving.length;
    return { provider, created, queued, people: userIds.size };
  });
  await auditManagementAction({
    principal, action: "app_provider.put", targetType: "app_provider", targetId: externalId,
    newState: { state: result.provider.state, revision: result.provider.revision, people: result.people, queued: result.queued },
    outcome: "success",
  }).catch(() => console.error("[audit] Failed to append the app provider audit"));
  if (result.queued) kickAppProviderQueue();
  // A lifecycle PUT can mean an update at the same address. Read its models now even when the record matches.
  if (jobsStarted && result.provider.state === "running") {
    void refreshAppModels(result.provider).catch(() => console.log("[pointer] App model list could not be read"));
  }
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
    if (!existing || existing.deletedAt) return false;
    const now = new Date();
    await tx.update(schema.managedAppProviders).set({ deletedAt: now, updatedAt: now, revision: existing.revision + 1 })
      .where(eq(schema.managedAppProviders.id, existing.id));
    await tx.update(schema.managedAppProviderPeople).set({ wanted: false, attempts: 0, nextAttemptAt: now, updatedAt: now })
      .where(eq(schema.managedAppProviderPeople.providerId, existing.id));
    return true;
  });
  await auditManagementAction({
    principal, action: "app_provider.delete", targetType: "app_provider", targetId: externalId,
    newState: { removed }, outcome: "success",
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

/** Names the engine refused in an owner's turn; the other rows were marked done. */
export class AppProviderRefusedError extends Error {
  constructor(readonly names: readonly string[]) {
    super(`The engine refused ${names.join(", ")}`);
    this.name = "AppProviderRefusedError";
  }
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
  sync: (owner: string) => Promise<unknown>;
};
const defaultRunner: AppProviderRunner = {
  run: (owner, action) => enginePool.run(owner, initialEngineConfig, action),
  sync: owner => syncEngineCatalog(owner, false),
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
    try {
      await processOwner(owner, runner, rows, work);
      return true;
    } catch (error) {
      // A refusal backs off only the refused names. Do not postpone a change received during this turn.
      const refused = error instanceof AppProviderRefusedError ? error.names : undefined;
      const failed = work.filter(row => !refused || refused.includes(row.provider.engineName));
      const attempts = Math.max(0, ...failed.map(row => row.person.attempts)) + 1;
      const wait = Math.min(30_000 * 2 ** (attempts - 1), MAX_BACKOFF_MS);
      for (const row of failed) {
        await db.update(schema.managedAppProviderPeople).set({ attempts, nextAttemptAt: new Date(Date.now() + wait) })
          .where(and(eq(schema.managedAppProviderPeople.userId, owner), eq(schema.managedAppProviderPeople.providerId, row.provider.id),
            sameTime(schema.managedAppProviderPeople.updatedAt, row.person.updatedAt),
            sql`(select revision from managed_app_providers where id = ${row.provider.id}) = ${row.provider.revision}`));
      }
      console.log(refused
        ? `[pointer] A person's engine refused ${refused.join(", ")}; retrying those in ${Math.round(wait / 1000)} s`
        : `[pointer] App providers could not reach a person's engine (${error instanceof Error ? error.name : "error"}); retrying in ${Math.round(wait / 1000)} s`);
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

async function processOwner(owner: string, runner: AppProviderRunner, rows: OwnerRow[], work: OwnerRow[]) {
  const fresh = new Set(rows.filter(row => wanted(row) && (row.person.pick === null || row.person.pick === "pending")).map(row => row.provider.engineName));
  const decided = new Map<string, "pending" | "none">();
  let refused: string[] = [];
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
      try {
        const refreshed = await engineCall(engine, "/api/model-discovery/refresh", "POST", { provider: row.provider.engineName });
        if (!refreshed.ok) refused.push(row.provider.engineName);
      } catch {
        refused.push(row.provider.engineName);
      }
    }
    const after = await usableConnections(engine, engineRows, offer);
    return Response.json({ usable: [...after].filter(([, ok]) => ok).map(([name]) => name) });
  });
  const usable = new Set(((await response.json()) as { usable: string[] }).usable);
  await runner.sync(owner);
  const picks = await pickModels(owner, rows, decided, usable, fresh);
  for (const row of work.filter(row => !refused.includes(row.provider.engineName))) {
    const pick = picks.get(row.provider.engineName);
    // Marked only when neither the record nor the person's row changed while the engine worked.
    const unchanged = and(
      eq(schema.managedAppProviderPeople.providerId, row.provider.id), eq(schema.managedAppProviderPeople.userId, owner),
      sameTime(schema.managedAppProviderPeople.updatedAt, row.person.updatedAt),
      sql`(select revision from managed_app_providers where id = ${row.provider.id}) = ${row.provider.revision}`,
    );
    await db.update(schema.managedAppProviderPeople).set({
      applied: wanted(row) ? target(row.provider, row.person) : REMOVED, refreshModels: false, attempts: 0, updatedAt: new Date(),
      ...(pick ? { pick: pick.pick, ...(pick.picked ? { picked: pick.picked } : {}) } : {}),
    }).where(unchanged);
  }
  for (const row of rows.filter(row => !work.includes(row))) {
    const pick = picks.get(row.provider.engineName);
    if (pick) await db.update(schema.managedAppProviderPeople).set({ pick: pick.pick, ...(pick.picked ? { picked: pick.picked } : {}), updatedAt: new Date() })
      .where(and(eq(schema.managedAppProviderPeople.providerId, row.provider.id), eq(schema.managedAppProviderPeople.userId, owner),
        sameTime(schema.managedAppProviderPeople.updatedAt, row.person.updatedAt)));
  }
  if (refused.length) throw new AppProviderRefusedError(refused);
}

// ── The pick ─────────────────────────────────────────────────

/** An app's chat models in its own order: an id naming an embedding model is skipped. */
export function pickOrder(appOrder: readonly string[] | null, accountModels: readonly { id: string; raw: unknown }[]): string[] {
  const kinds = new Map(accountModels.map(row => [row.id, storedModelKind(row.raw)]));
  const order = [...(appOrder ?? []).filter(id => kinds.has(id)), ...accountModels.map(row => row.id).filter(id => !(appOrder ?? []).includes(id))];
  return order.filter(id => !/embed/i.test(id) && kinds.get(id) === "chat");
}

/** Whether a group has an enabled entry one of the owner's active connections serves. */
async function groupHasLiveEntry(owner: string, groupId: string) {
  const [row] = await db.execute<{ live: boolean }>(sql`
    select exists (
      select 1 from model_group_entries e
        join provider_account_models pam on pam.provider_model_id = e.provider_model_key
        join provider_accounts pa on pa.id = pam.provider_account_id
       where e.group_id = ${groupId} and e.enabled
         and pa.user_id = ${owner} and pa.status = 'active'
         and (e.provider_account_id is null or e.provider_account_id = pa.id)
    ) as live`);
  return Boolean(row?.live);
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
    if (!group || other || await groupHasLiveEntry(owner, group.id)) { picks.set(name, { pick: "none" }); continue; }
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

const appModelReads = new Map<string, Promise<boolean>>();

/** Lifecycle and periodic reads of one endpoint finish in order, including after a same-address update. */
function refreshAppModels(provider: ProviderRow): Promise<boolean> {
  const previous = appModelReads.get(provider.id);
  const read = (previous ? previous.catch(() => false) : Promise.resolve()).then(async () => {
    const ids = await readAppModels(provider);
    if (!ids) return false;
    const modelsHash = hash([...ids].sort());
    const now = new Date();
    const changed = await db.transaction(async tx => {
      // Read the current hash under the row lock: an earlier scan may have changed it without a new revision.
      const [current] = await tx.select({ modelsHash: schema.managedAppProviders.modelsHash }).from(schema.managedAppProviders)
        .where(and(eq(schema.managedAppProviders.id, provider.id), eq(schema.managedAppProviders.revision, provider.revision)))
        .for("update");
      if (!current) return false;
      const changed = modelsHash !== current.modelsHash;
      await tx.update(schema.managedAppProviders).set({ modelIds: ids, modelsHash, modelsReadAt: now })
        .where(eq(schema.managedAppProviders.id, provider.id));
      if (changed) await tx.update(schema.managedAppProviderPeople)
        .set({ refreshModels: true, attempts: 0, nextAttemptAt: now, updatedAt: now })
        .where(and(eq(schema.managedAppProviderPeople.providerId, provider.id), eq(schema.managedAppProviderPeople.wanted, true)));
      return changed;
    });
    if (changed) kickAppProviderQueue();
    return changed;
  }).finally(() => { if (appModelReads.get(provider.id) === read) appModelReads.delete(provider.id); });
  appModelReads.set(provider.id, read);
  return read;
}

/**
 * Read each running app's model list (no engine). A changed list queues the catalog sync for each person who
 * has the provider. An app that does not answer changes nothing.
 */
export async function resyncAppProviderModels() {
  const providers = await db.select().from(schema.managedAppProviders).where(and(
    isNull(schema.managedAppProviders.deletedAt), eq(schema.managedAppProviders.state, "running"),
  ));
  let changed = 0;
  for (const provider of providers) {
    if (await refreshAppModels(provider)) changed++;
  }
  return { read: providers.length, changed };
}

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

/** Background jobs: the queue every 30 s (retries), the model lists every 5 minutes. */
export function startAppProviderJobs() {
  jobsStarted = true;
  kickAppProviderQueue();
  void resyncAppProviderModels().catch(() => console.log("[pointer] App model lists could not be read"));
  const queue = setInterval(kickAppProviderQueue, 30_000);
  const resync = setInterval(() => { void resyncAppProviderModels().catch(() => console.log("[pointer] App model lists could not be read")); }, 5 * 60_000);
  queue.unref?.(); resync.unref?.();
  return () => { jobsStarted = false; clearInterval(queue); clearInterval(resync); };
}

export type { EngineProvider };
