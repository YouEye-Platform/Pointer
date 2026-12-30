import { kindList, storedModelKinds, type ModelKind } from "./model-kind";

/**
 * A model group holds one ordered list of models per job. A row of the group is one model through one connection; its
 * `kinds` say which lists it is in: none stored means the model's main kind, as in groups from before there were
 * lists, and a further job of a model is only there when a person added it. All lists share the rows' `position`.
 */

type StoredEntry = { kinds?: unknown };

/** The lists a row is in, whatever its model does now. */
export function entryJobs(entry: StoredEntry, rawMetadata: unknown): ModelKind[] {
  const stored = kindList(entry.kinds);
  return stored?.length ? stored : [storedModelKinds(rawMetadata)[0]!];
}

/** The jobs a row does for the group now: a list it is in counts only while its model can do that job. */
export function servedJobs(entry: StoredEntry, rawMetadata: unknown): ModelKind[] {
  const can = storedModelKinds(rawMetadata);
  return entryJobs(entry, rawMetadata).filter(kind => can.includes(kind));
}

/** What to store for a row in these lists: nothing for the main kind alone, so it follows a corrected type. */
export function storedJobs(jobs: readonly ModelKind[], rawMetadata: unknown): ModelKind[] | null {
  return jobs.length === 1 && jobs[0] === storedModelKinds(rawMetadata)[0] ? null : [...new Set(jobs)];
}

/**
 * The group's rows with one list put in the order `wanted`, every other list keeping its own. `rows` are in today's
 * order with the lists each is in; `wanted` holds exactly the rows of that list. Only two rows that share a second
 * list as well can ask for the impossible, one order in each: the list being moved then decides.
 */
export function reorderJob(rows: readonly { id: string; jobs: readonly ModelKind[] }[], job: ModelKind, wanted: readonly string[]): string[] {
  const chains = [[...wanted]];
  for (const other of new Set(rows.flatMap(row => row.jobs)))
    if (other !== job) chains.push(rows.filter(row => row.jobs.includes(other)).map(row => row.id));
  const chainsOf = new Map(rows.map(row => [row.id, chains.filter(chain => chain.includes(row.id))]));
  const left = new Set(rows.map(row => row.id));
  const order: string[] = [];
  const take = (id: string) => {
    order.push(id);
    left.delete(id);
    for (const chain of chains) while (chain.length && !left.has(chain[0]!)) chain.shift();
  };
  while (left.size) take([...left].find(id => chainsOf.get(id)!.every(chain => chain[0] === id)) ?? chains[0]![0]!);
  return order;
}
