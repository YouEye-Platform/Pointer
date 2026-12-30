import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db";
import { kindList, type ModelKind } from "./model-kind";
import { kindsFromType } from "./provider-models";
import { readAnswer } from "./relay-answer";

/**
 * models.dev's types: which models make embeddings, pictures, speech and so on, and which are live voice or music
 * (Copyright © models.dev contributors, MIT; NOTICE.md). Only models it gives a type are kept, a few hundred; a model
 * no provider there gives one is a chat model, or its name says otherwise. Decision models are listed only with
 * `?type=all`.
 */
const MODEL_TYPES_URL = "https://models.dev/api.json?type=all";
const SETTING = "models_dev_types";
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_TYPES = 20_000;

type Stored = { etag: string | null; checkedAt: number; types: Record<string, ModelKind[]> };
export type ModelTypes = (id: string) => ModelKind[] | undefined;

const catalogSchema = z.record(z.string(), z.object({ models: z.record(z.string(), z.object({
  type: z.string().optional(), modalities: z.object({ output: z.array(z.string()).optional() }).optional(),
}).catch({})) }).catch({ models: {} }));

/** An id as the index keeps it: lower case, without a provider's path or a variant (`openai/gpt-x:free`). */
const bare = (id: string) => id.slice(id.lastIndexOf("/") + 1).toLowerCase().replace(/:(?:free|batch|beta|nitro|floor|extended)$/, "");

const CHAT = JSON.stringify(kindList(["chat"]));

/**
 * The types in a models.dev answer, by bare id. Providers that disagree about one model are counted: one that lists it
 * without a type says that it chats. Of as many for chat as for something else the other wins, as a missing type may
 * only be an omission.
 */
export function typesFromCatalog(value: unknown): Record<string, ModelKind[]> {
  const votes = new Map<string, Map<string, number>>();
  const typed = new Set<string>();
  for (const provider of Object.values(catalogSchema.parse(value))) for (const [id, model] of Object.entries(provider.models)) {
    const kinds = model.type ? kindsFromType(model.type, model.modalities?.output, id) : undefined;
    if (model.type && !kinds) continue;
    const counts = votes.get(bare(id)) ?? new Map<string, number>();
    const vote = kinds ? JSON.stringify(kinds) : CHAT;
    counts.set(vote, (counts.get(vote) ?? 0) + 1);
    votes.set(bare(id), counts);
    if (kinds) typed.add(bare(id));
  }
  return Object.fromEntries([...votes].filter(([id]) => typed.has(id)).sort(([a], [b]) => a < b ? -1 : 1).slice(0, MAX_TYPES).map(([id, counts]) =>
    [id, JSON.parse([...counts].sort((a, b) => b[1] - a[1] || Number(a[0] === CHAT) - Number(b[0] === CHAT) || (a[0] < b[0] ? -1 : 1))[0]![0]) as ModelKind[]]));
}

async function stored(): Promise<Stored | undefined> {
  const [row] = await db.select({ value: schema.systemSettings.value }).from(schema.systemSettings).where(eq(schema.systemSettings.key, SETTING)).limit(1);
  if (!row) return undefined;
  try {
    const value = JSON.parse(row.value) as Partial<Stored>;
    return { etag: typeof value.etag === "string" ? value.etag : null, checkedAt: Number(value.checkedAt) || 0,
      types: Object.fromEntries(Object.entries(value.types ?? {}).map(([id, kinds]) => [id, kindList(kinds) ?? []])) };
  } catch { return undefined; }
}

async function store(value: Stored) {
  const row = { key: SETTING, value: JSON.stringify(value), updatedAt: new Date() };
  await db.insert(schema.systemSettings).values(row).onConflictDoUpdate({ target: schema.systemSettings.key, set: row });
}

/** The saved types, looked up by a model's id as its provider writes it. */
export async function modelTypes(): Promise<ModelTypes> {
  const types = new Map(Object.entries((await stored())?.types ?? {}));
  return id => types.get(bare(id));
}

/** Names the saved types, for what was worked out from them. */
export const modelTypesDigest = async () => JSON.stringify((await stored())?.types ?? {});

/** Read models.dev again when the saved types are older than `maxAgeMs`. True when they changed. */
export async function refreshModelTypes(maxAgeMs: number, fetchImpl: (url: string, init: RequestInit) => Promise<Response> = fetch): Promise<boolean> {
  const previous = await stored();
  if (previous && Date.now() - previous.checkedAt < maxAgeMs) return false;
  const response = await fetchImpl(MODEL_TYPES_URL, { signal: AbortSignal.timeout(60_000),
    headers: { accept: "application/json", "user-agent": "YouEye-AI", ...(previous?.etag ? { "if-none-match": previous.etag } : {}) } });
  if (response.status === 304 && previous) { await store({ ...previous, checkedAt: Date.now() }); return false; }
  if (!response.ok) { await response.body?.cancel().catch(() => {}); throw new Error(`models.dev answered ${response.status}`); }
  const types = typesFromCatalog(JSON.parse(new TextDecoder().decode(await readAnswer(response, MAX_BYTES, 30_000))));
  if (!Object.keys(types).length) throw new Error("models.dev listed no types");
  await store({ etag: response.headers.get("etag"), checkedAt: Date.now(), types });
  return JSON.stringify(types) !== JSON.stringify(previous?.types);
}
