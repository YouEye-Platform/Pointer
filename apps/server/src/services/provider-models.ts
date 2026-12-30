import { createHash } from "node:crypto";
import { offered } from "@pointer/contracts/offered-providers";
import { kindsFromOutputModalities, type ModelKind } from "./model-kind";
import { connectionVendor } from "./provider-vendor";
import { parseJson, readAnswer } from "./relay-answer";
import { relayFetch, relayUrl, type RelayConnection } from "./relay";

/**
 * A provider's own model list, read by Pointer itself and without an engine: the engine lists chat models only for
 * some providers (an OpenAI API key, OpenRouter), and passes on no word about what a model does.
 */

export type ListedModel = {
  id: string;
  name?: string;
  /** What the provider says the model does, its main job first; empty for a job no route serves; absent when it does not say. */
  kinds?: ModelKind[];
  contextWindow?: number;
  /** The voices of a text-to-speech model, when the list names them. */
  voices?: string[];
};

const LIST_TIMEOUT_MS = 8_000;
const MAX_LIST_BYTES = 16 * 1024 * 1024;
const MAX_MODELS = 5_000;
const MAX_VOICES = 200;

type Row = Record<string, unknown>;
const record = (value: unknown): Row | undefined => value && typeof value === "object" && !Array.isArray(value) ? value as Row : undefined;
const strings = (value: unknown): string[] | undefined => Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : undefined;

/**
 * The words providers use for a model's job (LocalAI's and Ollama's `capabilities`, LiteLLM's `mode`, Together's and
 * models.dev's `type`, Hugging Face's `task`). `null` is a job without a route here. "speech" is speech from text.
 */
const JOB_WORDS: Record<string, ModelKind | null> = {
  chat: "chat", completion: "chat", completions: "chat", llm: "chat", vlm: "chat", language: "chat", code: "chat", responses: "chat",
  "text-generation": "chat", "image-text-to-text": "chat",
  embedding: "embedding", embeddings: "embedding", "feature-extraction": "embedding", "sentence-similarity": "embedding",
  rerank: "rerank", reranker: "rerank", reranking: "rerank", "text-ranking": "rerank",
  decision: "decision", decisions: "decision",
  transcript: "speech", transcribe: "speech", transcription: "speech", audio_transcription: "speech", stt: "speech", asr: "speech",
  "automatic-speech-recognition": "speech",
  tts: "tts", speech: "tts", audio_speech: "tts", "text-to-speech": "tts",
  image: "image", image_generation: "image", image_edit: "image", "image-generation": "image", "text-to-image": "image", "image-to-image": "image",
  video: "video", video_generation: "video", "video-generation": "video", "text-to-video": "video", "image-to-video": "video",
  moderation: null, realtime: null, realtime_audio: null, music: null, sound_generation: null, audio_transform: null, ocr: null, vad: null,
  detection: null, diarization: null, face_recognition: null, speaker_recognition: null, sound_classification: null, token_classify: null,
};

/** A model whose words name a job besides chat does that job: servers put "chat" on such models as well. */
function kindsFromWords(words: readonly string[]): ModelKind[] | undefined {
  const known = words.map(word => word.toLowerCase()).filter(word => Object.hasOwn(JOB_WORDS, word)).map(word => JOB_WORDS[word]!);
  if (!known.length) return undefined;
  const kinds = [...new Set(known.filter((kind): kind is ModelKind => kind !== null))];
  const jobs = kinds.filter(kind => kind !== "chat");
  return jobs.length ? jobs : kinds;
}

/** models.dev's `type` (absent for a chat model) as kinds; a picture model that also answers in text chats first. */
export function kindsFromType(type: string, output: readonly string[] | undefined, id: string): ModelKind[] | undefined {
  // Together's word for a voice; in a list of capabilities it can also mean that a chat model hears.
  const kinds = type.toLowerCase() === "audio" ? ["tts" as const] : kindsFromWords([type]);
  if (!kinds?.length) return kinds;
  const kind = kinds[0]!;
  return kind === "image" || kind === "video" ? kindsFromOutputModalities([...(output ?? []), kind], id) : [kind];
}

/** Capabilities that a chat model may also list for what it takes in; only LocalAI's and Ollama's mean what it makes. */
const TAKEN_IN = new Set(["image", "video", "speech"]);

/**
 * What one row of a provider's list says about the model's job, in whichever words that provider uses. `own`: the row
 * is from LocalAI's list of capabilities.
 */
export function statedKinds(row: Row, own = false): ModelKind[] | undefined {
  const id = typeof row.id === "string" ? row.id : "";
  const said = strings(row.capabilities) ?? [];
  const chats = said.some(word => JOB_WORDS[word.toLowerCase()] === "chat");
  const words = kindsFromWords(own || !chats ? said : said.filter(word => !TAKEN_IN.has(word.toLowerCase())));
  if (words) return words;
  // Mistral's yes-and-no form: only its chat models say `completion_chat`.
  const flags = record(row.capabilities);
  if (flags) {
    const jobs = kindsFromWords([...(flags.audio_transcription === true ? ["transcription"] : []), ...(flags.audio_speech === true ? ["tts"] : [])]);
    if (flags.completion_chat === true) return ["chat"];
    if (jobs) return jobs;
  }
  const output = strings(record(row.architecture)?.output_modalities) ?? strings(row.output_modalities);
  for (const field of [record(row.model_info)?.mode, row.mode, row.type, row.task, row.model_type])
    if (typeof field === "string") {
      const kinds = kindsFromType(field, output, id);
      if (kinds) return kinds;
    }
  return kindsFromOutputModalities(output, id);
}

const positive = (...values: unknown[]) => values.find((value): value is number => Number.isInteger(value) && Number(value) > 0);

function listed(row: unknown, own = false): ListedModel[] {
  const value = record(row);
  if (!value || typeof value.id !== "string" || !value.id || value.id.length > 300) return [];
  const kinds = statedKinds(value, own);
  const voices = strings(value.supported_voices)?.filter(voice => voice.length > 0 && voice.length <= 100).slice(0, MAX_VOICES);
  const name = [value.name, value.display_name].find((entry): entry is string => typeof entry === "string" && entry.trim().length > 0 && entry.length <= 200);
  const contextWindow = positive(value.context_length, value.context_window, value.context_size, value.max_context_length);
  return [{ id: value.id, ...(name && name !== value.id ? { name: name.trim() } : {}), ...(kinds ? { kinds } : {}),
    ...(contextWindow ? { contextWindow } : {}), ...(voices?.length ? { voices } : {}) }];
}

type Read = (path: string, body?: object) => Promise<unknown>;

function reader(connection: RelayConnection): Read {
  return async (path, body) => {
    const url = /^https?:/.test(path) ? path : relayUrl(connection.baseUrl, "") + path;
    const response = await relayFetch(connection, url, { method: body ? "POST" : "GET", accept: "application/json", headerTimeoutMs: LIST_TIMEOUT_MS,
      ...(body ? { body: JSON.stringify(body), contentType: "application/json" } : {}) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      // A server that is busy or starting may answer the next time; any other status is its answer.
      if (response.status === 429 || response.status >= 500) throw new Error(`The list answered ${response.status}`);
      return undefined;
    }
    return parseJson(await readAnswer(response, MAX_LIST_BYTES, LIST_TIMEOUT_MS));
  };
}

const rowsOf = (value: unknown): unknown[] | undefined => Array.isArray(value) ? value : Array.isArray(record(value)?.data) ? record(value)!.data as unknown[] : undefined;

/** Ollama says a model's capabilities only one model at a time; what it said is kept until
 *  the model is fetched again, which its list dates. */
const shown = new Map<string, ModelKind[]>();
const MAX_SHOWN = 2_000;
async function ollamaKinds(connection: RelayConnection, read: Read, ids: readonly string[], rows: readonly unknown[]): Promise<Map<string, ModelKind[]>> {
  const origin = new URL(connection.baseUrl).origin;
  const dated = new Map(rows.map(row => [record(row)?.id, record(row)?.created]));
  const key = (id: string) => `${origin} ${id} ${dated.get(id) ?? ""}`;
  const waiting = ids.filter(id => !shown.has(key(id))).slice(0, 200);
  await Promise.all([1, 2, 3, 4].map(async () => {
    for (let id = waiting.shift(); id !== undefined; id = waiting.shift()) {
      const kinds = kindsFromWords(strings(record(await read(`${origin}/api/show`, { model: id }).catch(() => undefined))?.capabilities) ?? []);
      if (!kinds) continue;
      if (shown.size >= MAX_SHOWN) shown.delete(shown.keys().next().value!);
      shown.set(key(id), kinds);
    }
  }));
  return new Map(ids.flatMap(id => { const kinds = shown.get(key(id)); return kinds ? [[id, kinds] as const] : []; }));
}

/** LiteLLM's `/model/info`: a row per deployment, with the model's name as callers use it and its `mode`. */
function litellmModels(value: unknown): Map<string, ListedModel> {
  return byId((rowsOf(value) ?? []).flatMap(entry => {
    const row = record(entry);
    const kinds = row && statedKinds({ id: row.model_name, model_info: row.model_info });
    return row && typeof row.model_name === "string" && kinds ? [{ id: row.model_name, kinds }] : [];
  }));
}

/** What a server's second list last said, so that one read of it that fails does not look like a change. */
const detailsKept = new Map<string, Map<string, ListedModel>>();
async function details(address: string, read: () => Promise<Map<string, ListedModel>>): Promise<Map<string, ListedModel>> {
  try {
    const answer = await read();
    detailsKept.delete(address);
    if (detailsKept.size >= 200) detailsKept.delete(detailsKept.keys().next().value!);
    if (answer.size) detailsKept.set(address, answer);
    return answer;
  } catch { return detailsKept.get(address) ?? new Map(); }
}
const byId = (models: readonly ListedModel[]) => new Map(models.map(model => [model.id, model]));

/**
 * The provider's list, in its order, or undefined when it does not answer. A server on the owner's network, a custom
 * endpoint or a Market app is also asked the way LocalAI, Ollama and LiteLLM say what each model does.
 */
export async function readProviderModels(connection: RelayConnection): Promise<ListedModel[] | undefined> {
  const read = reader(connection);
  const own = connection.allowPrivateNetwork || connection.app || !offered(connection.name);
  try {
    const openRouter = connectionVendor(connection) === "openrouter";
    const rows = rowsOf(await read(openRouter ? "/models?output_modalities=all" : "/models"));
    if (!rows) return undefined;
    // Asked only once the list is there: an app that is still starting is asked for its list again and again.
    const detailed = own && rows.length ? await details(`${connection.baseUrl} capabilities`, async () =>
      byId((rowsOf(await read("/models/capabilities")) ?? []).flatMap(row => listed(row, true)))) : new Map<string, ListedModel>();
    const models = byId(rows.slice(0, MAX_MODELS).flatMap(row => listed(row)));
    for (const [id, model] of detailed) if (models.has(id)) models.set(id, { ...models.get(id)!, ...model });
    const silent = () => [...models.values()].filter(model => !model.kinds).map(model => model.id);
    if (own && silent().length) {
      const ollama = rows.some(row => record(row)?.owned_by === "library") || /(?:^|-)ollama$/.test(connection.name);
      if (ollama) for (const [id, kinds] of await ollamaKinds(connection, read, silent(), rows)) models.get(id)!.kinds = kinds;
      else for (const [id, { kinds }] of await details(`${connection.baseUrl} info`, async () => litellmModels(await read("/model/info"))))
        if (kinds && models.has(id) && !models.get(id)!.kinds) models.get(id)!.kinds = kinds;
    }
    return [...models.values()];
  } catch { return undefined; }
}

/** What of a list makes a sync worth it: the models and what the provider says they do. */
export function listFingerprint(models: readonly ListedModel[]): string {
  const rows = models.map(model => [model.id, ...(model.kinds ?? ["?"])]).sort((a, b) => a[0]! < b[0]! ? -1 : 1);
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex").slice(0, 32);
}
