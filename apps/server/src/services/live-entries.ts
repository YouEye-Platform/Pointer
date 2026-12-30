import { sql } from "drizzle-orm";
import { db } from "../db";
import { servedJobs } from "./group-jobs";
import type { ModelKind } from "./model-kind";

/**
 * The enabled entries of these groups that work now, by the rule of `authorizedTargets` (routes/inference.ts): the
 * connection the entry names is an active engine connection of the groups' owner and still offers the entry's model.
 * A connection that lists no models offers none, so a stopped app's entries are not here. With `job`, only the
 * entries of that list.
 */
export async function liveGroupEntries(owner: string, groupIds: readonly string[], job?: ModelKind): Promise<Set<string>> {
  if (!groupIds.length) return new Set();
  const rows = await db.execute<{ id: string; kinds: unknown; raw: unknown }>(sql`
    select e.id, e.kinds, m.raw_metadata as raw from model_group_entries e
      left join provider_models m on m.id = e.provider_model_key
     where e.group_id in (${sql.join(groupIds.map(id => sql`${id}`), sql`, `)}) and e.enabled
       and exists (
         select 1 from provider_account_models pam
           join provider_accounts pa on pa.id = pam.provider_account_id
          where pam.provider_model_id = e.provider_model_key and pa.id = e.provider_account_id
            and pa.user_id = ${owner} and pa.status = 'active' and pa.engine_provider is not null)`);
  return new Set([...rows].filter(row => !job || servedJobs(row, row.raw).includes(job)).map(row => row.id));
}
