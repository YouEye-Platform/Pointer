/** What a model makes, as the server reports it (catalog items and group entries). */
export const MODEL_KINDS = ["chat", "image", "speech", "video", "tts", "embedding", "rerank", "decision"] as const;
export type ModelKind = typeof MODEL_KINDS[number];

/** A missing kind (an older server) is a chat model. */
export function kindOf(item: { kind?: ModelKind | null }): ModelKind {
  return item.kind && (MODEL_KINDS as readonly string[]).includes(item.kind) ? item.kind : "chat";
}

/** The order in which screens name the jobs. */
export const JOB_ORDER: readonly ModelKind[] = ["chat", "image", "video", "speech", "tts", "embedding", "rerank", "decision"];

type Listed = { id: string; kind?: ModelKind | null; kinds?: readonly ModelKind[] | null };

/** The lists of a group an entry is in. */
export const jobsOf = (entry: Listed): readonly ModelKind[] => entry.kinds?.length ? entry.kinds : [kindOf(entry)];

/** A group as one list per job that has models, each in the group's order. */
export function jobLists<T extends Listed>(entries: readonly T[]): { kind: ModelKind; entries: T[] }[] {
  return JOB_ORDER.map(kind => ({ kind, entries: entries.filter(entry => jobsOf(entry).includes(kind)) })).filter(list => list.entries.length > 0);
}

/** One list's order after moving an entry up or down; null when it cannot move that way. */
export function movedInList(list: readonly { id: string }[], entryId: string, delta: -1 | 1): string[] | null {
  const ids = list.map(entry => entry.id);
  const from = ids.indexOf(entryId), to = from + delta;
  if (from < 0 || to < 0 || to >= ids.length) return null;
  [ids[from], ids[to]] = [ids[to]!, ids[from]!];
  return ids;
}

/** Whether an entry's model still does the job of the list it is in (an older server does not say: it does). */
export const doesJob = (entry: { modelKinds?: readonly ModelKind[] | null }, kind: ModelKind) => !entry.modelKinds || entry.modelKinds.includes(kind);

/** The model a list answers with first: the first that is on, connected and able. */
export const firstChoice = <T extends { enabled: boolean; providerAvailable: boolean; modelKinds?: readonly ModelKind[] | null }>(list: readonly T[], kind: ModelKind) =>
  list.find(entry => entry.enabled && entry.providerAvailable && doesJob(entry, kind));

/** How many models of each type, in the order screens name the types; a model counts once, by its main job. */
export function typeCounts(models: readonly { kinds: readonly ModelKind[] }[]): { kind: ModelKind; count: number }[] {
  return JOB_ORDER.map(kind => ({ kind, count: models.filter(model => (model.kinds[0] ?? "chat") === kind).length })).filter(row => row.count > 0);
}

/** Whether chat's own measures (context, tools and vision, chat benchmarks) say something about a type; none chosen means any. */
export const chatMeasures = (kind: ModelKind | "") => !kind || kind === "chat" || kind === "decision";
/** Whether a type reads text up to a limit in tokens. */
export const readsTokens = (kind: ModelKind | "") => chatMeasures(kind) || kind === "embedding" || kind === "rerank";
