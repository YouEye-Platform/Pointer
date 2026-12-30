import { and, eq, sql } from "drizzle-orm";
import { APP_PROVIDER_PREFIX } from "@pointer/contracts/provider-file";
import { db, schema } from "../db";
import { KEY_STATES, type KeyState } from "./key-answer";

/**
 * What a provider last said about the key of a connection: that it refuses it, or that the account is out of credit.
 * It comes from the requests people and apps make, never from one of its own, and only the screens read it: a request
 * still goes to the provider, whose next good answer clears it.
 */

/** What is stored, as far as this process knows, so that a chat costs a write only when something changed. */
const known = new Map<string, KeyState | null>();
const MAX_KNOWN = 5000;
let writing: Promise<unknown> = Promise.resolve();

const identity = (owner: string, connection: string) => `${owner}\u0000${connection}`;

/** Remember what an answer said about the key of `connection` (the engine's name). An app's own key is the app's
 *  matter. Never holds a request up. */
export function noteKeyState(owner: string, connection: string, state: KeyState | null | undefined): void {
  if (state === undefined || connection.startsWith(APP_PROVIDER_PREFIX) || known.get(identity(owner, connection)) === state) return;
  void saveKeyState(owner, connection, state).catch(() => {});
}

/** Set it and wait: after a change of the keys nothing is known about them. */
export function saveKeyState(owner: string, connection: string, state: KeyState | null): Promise<void> {
  const id = identity(owner, connection);
  if (known.size >= MAX_KNOWN && !known.has(id)) known.delete(known.keys().next().value!);
  known.set(id, state);
  const write = writing.then(async () => {
    await db.update(schema.providerAccounts).set({ keyState: state }).where(and(
      eq(schema.providerAccounts.userId, owner), eq(schema.providerAccounts.engineProvider, connection),
      sql`${schema.providerAccounts.keyState} is distinct from ${state}`));
  });
  writing = write.catch(() => { known.delete(id); });
  return write;
}

/** Every note made so far is stored (tests). */
export const keyStatesSaved = () => writing;

/** The connections of `owner` whose key the provider refused or that ran out of credit. */
export async function keyStates(owner: string): Promise<Map<string, KeyState>> {
  const rows = await db.select({ name: schema.providerAccounts.engineProvider, state: schema.providerAccounts.keyState })
    .from(schema.providerAccounts).where(and(eq(schema.providerAccounts.userId, owner), sql`${schema.providerAccounts.keyState} is not null`));
  return new Map(rows.flatMap(row => row.name && (KEY_STATES as readonly unknown[]).includes(row.state) ? [[row.name, row.state as KeyState] as const] : []));
}
