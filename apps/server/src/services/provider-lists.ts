import { and, eq, like, ne, not, sql } from "drizzle-orm";
import { APP_PROVIDER_PREFIX } from "@pointer/contracts/provider-file";
import { db, schema } from "../db";
import { listFingerprint, readProviderModels, type ListedModel } from "./provider-models";
import { isRelayRefusal, relayConnection } from "./relay";

/**
 * A person's own key and local providers get new models too: once an hour Pointer reads each one's model list itself,
 * one person at a time, and only a list that changed starts that person's engine for a sync. (App providers have their
 * own round, services/app-providers.ts.)
 */

const FINGERPRINT = "provider_list:";
const EVERY_MS = 60 * 60_000;
const FIRST_AFTER_MS = 2 * 60_000;

/** The lists of an owner's connections, by engine name; undefined for one that does not answer or that the relay cannot use. */
export async function readOwnerLists(owner: string, names: readonly string[]): Promise<Map<string, ListedModel[] | undefined>> {
  return new Map(await Promise.all(names.map(async name => {
    const connection = await relayConnection(owner, name).catch(() => undefined);
    return [name, connection && !isRelayRefusal(connection) ? await readProviderModels(connection) : undefined] as const;
  })));
}

/** Remember the list a sync published, by provider account. */
export async function saveListFingerprint(accountId: string, models: readonly ListedModel[]) {
  const row = { key: FINGERPRINT + accountId, value: listFingerprint(models), updatedAt: new Date() };
  await db.insert(schema.systemSettings).values(row).onConflictDoUpdate({ target: schema.systemSettings.key, set: row });
}

/**
 * Forget the lists whose models an older release has replaced since (a rollback), so the next round takes them again: it
 * leaves this memory alone, writes models without the number of the kind rules, and always the account, which a sync
 * here writes before it remembers the list.
 */
export async function forgetReplacedLists() {
  await db.execute(sql`delete from system_settings s using provider_accounts a where s.key = ${FINGERPRINT} || a.id
    and (a.updated_at > s.updated_at or exists (select 1 from provider_models m
      where m.provider_id = a.provider_id and m.raw_metadata ? 'engineSelector' and not m.raw_metadata ? 'kindRules'))`);
}

/** Which of these accounts have a remembered list, and whether it is still the same. */
export async function rememberedList(accountId: string, models: readonly ListedModel[]): Promise<"none" | "same" | "other"> {
  const [row] = await db.select({ value: schema.systemSettings.value }).from(schema.systemSettings)
    .where(eq(schema.systemSettings.key, FINGERPRINT + accountId)).limit(1);
  return !row ? "none" : row.value === listFingerprint(models) ? "same" : "other";
}

/** Takes a person's changed connections into their catalog. */
type ListSync = (owner: string, changed: readonly string[]) => Promise<unknown>;

/** Read everyone's lists once; `sync` is called for each person with a changed one. */
export async function refreshProviderLists(sync: ListSync) {
  const accounts = await db.select({ id: schema.providerAccounts.id, owner: schema.providerAccounts.userId, name: schema.providerAccounts.engineProvider })
    .from(schema.providerAccounts).where(and(eq(schema.providerAccounts.status, "active"), ne(schema.providerAccounts.engineProvider, ""),
      not(like(schema.providerAccounts.engineProvider, `${APP_PROVIDER_PREFIX}%`))));
  const known = new Map((await db.select({ key: schema.systemSettings.key, value: schema.systemSettings.value }).from(schema.systemSettings)
    .where(like(schema.systemSettings.key, `${FINGERPRINT}%`))).map(row => [row.key.slice(FINGERPRINT.length), row.value]));
  // What is remembered of an account that is gone goes too.
  await db.execute(sql`delete from system_settings where key like ${`${FINGERPRINT}%`}
    and substr(key, ${FINGERPRINT.length + 1}::int) not in (select id from provider_accounts)`);
  let changed = 0;
  for (const owner of new Set(accounts.map(row => row.owner))) {
    const mine = accounts.filter(row => row.owner === owner);
    const lists = await readOwnerLists(owner, mine.map(row => row.name!));
    const names = mine.filter(row => { const list = lists.get(row.name!); return list && listFingerprint(list) !== known.get(row.id); }).map(row => row.name!);
    if (!names.length) continue;
    changed++;
    await sync(owner, names).catch(() => console.log("[pointer] A person's changed model list could not be taken yet; the next round tries again"));
  }
  return { people: new Set(accounts.map(row => row.owner)).size, changed };
}

export function startProviderListJobs(sync: ListSync) {
  const run = async () => {
    await refreshProviderLists(sync).catch(() => console.log("[pointer] The model lists of the connections could not be read"));
    setTimeout(() => void run(), EVERY_MS).unref();
  };
  setTimeout(() => void run(), FIRST_AFTER_MS).unref();
}
