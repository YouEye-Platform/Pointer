/** What a model makes, as the server reports it (catalog items and group entries). */
export const MODEL_KINDS = ["chat", "image", "speech", "video", "tts"] as const;
export type ModelKind = typeof MODEL_KINDS[number];

/** A missing kind (an older server) is a chat model. */
export function kindOf(item: { kind?: ModelKind | null }): ModelKind {
  return item.kind && (MODEL_KINDS as readonly string[]).includes(item.kind) ? item.kind : "chat";
}

/**
 * Chat models first, in their group order (they take the routing aliases), then
 * image, speech, video and text-to-speech models, which apps call through their
 * own routes (text to speech has none yet) and which never take the aliases.
 */
export function splitByKind<T extends { kind?: ModelKind | null }>(entries: readonly T[]): { chat: T[]; media: T[] } {
  return {
    chat: entries.filter(entry => kindOf(entry) === "chat"),
    media: entries.filter(entry => kindOf(entry) !== "chat"),
  };
}

/**
 * The group order after moving one entry up or down within its own section:
 * it swaps places with the nearest entry of the same section, so the other
 * section's order never changes. Null when it cannot move that way.
 */
export function moveWithinSection<T extends { id: string; kind?: ModelKind | null }>(entries: readonly T[], entryId: string, delta: -1 | 1): string[] | null {
  const ids = entries.map(entry => entry.id);
  const from = ids.indexOf(entryId);
  if (from < 0) return null;
  const media = kindOf(entries[from]!) !== "chat";
  let to = from + delta;
  while (to >= 0 && to < entries.length && (kindOf(entries[to]!) !== "chat") !== media) to += delta;
  if (to < 0 || to >= entries.length) return null;
  [ids[from], ids[to]] = [ids[to]!, ids[from]!];
  return ids;
}
