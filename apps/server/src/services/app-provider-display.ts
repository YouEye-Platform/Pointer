import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "../db";

function ownerAppRows(owner: string) {
  const providers = schema.managedAppProviders;
  const people = schema.managedAppProviderPeople;
  const accounts = schema.providerAccounts;
  return db.select({
    engineName: providers.engineName,
    name: providers.name,
    icon: providers.icon,
    state: providers.state,
    paused: people.paused,
    providerId: accounts.providerId,
  }).from(people)
    .innerJoin(providers, eq(people.providerId, providers.id))
    .leftJoin(accounts, and(eq(accounts.userId, people.userId), eq(accounts.engineProvider, providers.engineName)))
    .where(and(eq(people.userId, owner), eq(people.wanted, true), isNull(providers.deletedAt)));
}

/** The connections API identifies providers by engine name, including before their models are discovered. */
export async function ownerAppProviders(owner: string) {
  const rows = await ownerAppRows(owner);
  return new Map(rows.map(({ engineName, name, icon, state, paused }) => [engineName, { name, icon, state, paused }]));
}

/** Catalog and group routes use the owner's provider IDs. A stopped or paused app keeps its icon. */
export async function ownerAppProviderIcons(owner: string) {
  const rows = await ownerAppRows(owner);
  return new Map(rows.flatMap(({ providerId, icon }) => providerId && icon ? [[providerId, icon] as const] : []));
}
