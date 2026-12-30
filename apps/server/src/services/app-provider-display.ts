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

/** How the owner's app providers are shown: icons by provider ID, which catalog and group routes use, and the
 *  apps' names by engine name ("app-ollama" is "Ollama"). A stopped or paused app keeps both. */
export async function ownerAppProviderLooks(owner: string) {
  const rows = await ownerAppRows(owner);
  return {
    icons: new Map(rows.flatMap(({ providerId, icon }) => providerId && icon ? [[providerId, icon] as const] : [])),
    names: new Map(rows.map(({ engineName, name }) => [engineName, name] as const)),
  };
}
