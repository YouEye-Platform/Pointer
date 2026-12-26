import { sql } from "drizzle-orm";
import { db } from "../db";

/**
 * The enabled entries of these groups that work now, by the rule of `authorizedTargets` (routes/inference.ts): the
 * connection the entry names is an active engine connection of the groups' owner and still offers the entry's model.
 * A connection that lists no models offers none, so a stopped app's entries are not here.
 */
export async function liveGroupEntries(owner: string, groupIds: readonly string[]): Promise<Set<string>> {
  if (!groupIds.length) return new Set();
  const rows = await db.execute<{ id: string }>(sql`
    select e.id from model_group_entries e
     where e.group_id in (${sql.join(groupIds.map(id => sql`${id}`), sql`, `)}) and e.enabled
       and exists (
         select 1 from provider_account_models pam
           join provider_accounts pa on pa.id = pam.provider_account_id
          where pam.provider_model_id = e.provider_model_key and pa.id = e.provider_account_id
            and pa.user_id = ${owner} and pa.status = 'active' and pa.engine_provider is not null)`);
  return new Set([...rows].map(row => row.id));
}
