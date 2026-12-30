/**
 * What a model does: chat (text through the chat protocols), images, speech (transcription), video, tts (speech from
 * text), embedding (text as numbers, to search by meaning), rerank (documents ordered by how well they answer) or
 * decision (answers to closed questions). Derived data, recomputed at every catalog sync and kept in provider model
 * `raw_metadata` (no schema change); an older release reads a kind it does not know as chat.
 */
export const MODEL_KINDS = ["chat", "image", "speech", "video", "tts", "embedding", "rerank", "decision"] as const;
export type ModelKind = typeof MODEL_KINDS[number];

export function isModelKind(value: unknown): value is ModelKind {
  return typeof value === "string" && (MODEL_KINDS as readonly string[]).includes(value);
}

/** A list of kinds as stored or sent: known ones, each once, in order; undefined for anything else. */
export function kindList(value: unknown): ModelKind[] | undefined {
  return Array.isArray(value) ? [...new Set(value.filter(isModelKind))] : undefined;
}

const record = (raw: unknown) => raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};

/** Read a stored kind; rows written before kinds existed are chat models. */
export function storedModelKind(raw: unknown): ModelKind {
  const kind = record(raw).kind;
  return isModelKind(kind) ? kind : "chat";
}

/** Every kind of a stored model, its main one first (`alsoKinds`: a model that chats and also decides, or draws). */
export function storedModelKinds(raw: unknown): ModelKind[] {
  return [...new Set([storedModelKind(raw), ...(kindList(record(raw).alsoKinds) ?? [])])];
}

/** The voices a text-to-speech model's provider lists for it, when it lists any. */
export function storedVoices(raw: unknown): string[] | undefined {
  const voices = record(raw).voices;
  return Array.isArray(voices) && voices.length ? voices.filter((voice): voice is string => typeof voice === "string") : undefined;
}

// The pinned engine's own model families, mirrored here so the server never
// loads engine internals (engine-media-lists.test.ts checks them against it).
/** Transcription models the engine's /v1/audio/transcriptions accepts. */
export const ENGINE_TRANSCRIPTION_MODELS = ["gpt-4o-transcribe", "gpt-4o-mini-transcribe", "whisper-1", "gpt-transcribe"] as const;
/** Media-generation families the engine keeps out of its chat catalog. */
export const ENGINE_MEDIA_GENERATION_FAMILIES = [
  "dall-e", "dalle", "imagen", "sora", "veo", "flux", "kling",
  "seedance", "hailuo", "stable-diffusion", "sdxl", "midjourney",
] as const;
/** Gemini models that answer in chat with inline images; the engine serves them as chat. */
export const ENGINE_IMAGE_CHAT_MODELS = ["gemini-3.1-flash-image", "gemini-2.0-flash-preview-image-generation", "gemini-3-pro-image-preview"] as const;

/** A word of a model id: between separators (`flux.1-dev`, `kokoro:v1`, `sd3_medium`), or followed by a number (`wan2.2`). */
const word = (...words: string[]) => new RegExp(`(?:^|[/_.:\\s-])(?:${words.join("|")})(?:[/_.:\\s-]|$|\\d)`, "i");
const mediaGeneration = word("image", "video", ...ENGINE_MEDIA_GENERATION_FAMILIES);
const videoFamilies = word("video", "sora", "veo", "kling", "seedance", "hailuo",
  "wan", "ltx", "ltxv", "ltx-video", "hunyuanvideo", "cogvideox?", "mochi", "vidu", "pixverse", "t2v", "i2v");
const filmWords = word("video", "t2v", "i2v", "image-to-video");
const imageFamilies = word("qwen-image", "z-image", "sd", "sd-turbo", "stablediffusion", "dreamshaper", "seedream", "recraft",
  "ideogram", "hidream", "kandinsky", "pixart", "cogview", "kolors");
// Speech means transcription (audio in, text out). Text-to-speech (text in, audio out) is its
// own kind: tts-1, gpt-4o-mini-tts, and self-hosted voices such as Kokoro and Piper.
const speechFamilies = word("whisper", "faster-whisper", "whisperx", "transcribe", "stt", "asr", "parakeet", "moonshine", "sensevoice", "wav2vec", "scribe");
const textToSpeech = new RegExp(`${word("tts", "xtts", "kokoros?", "piper", "chatterbox", "orpheus", "bark", "parler", "vibevoice", "zonos", "fish-speech", "voice-[a-z]{2}").source}|(?:oute|melo)tts`, "i");
// Re-ranking comes before embeddings: a re-ranker is often named after its embedding family (bge-reranker-v2-m3).
const rerankFamilies = new RegExp(`rerank|${word("ms-marco", "cross-encoder").source}`, "i");
const embeddingFamilies = new RegExp(`embed|${word("bge", "e5", "gte", "minilm", "mini-lm", "all-mpnet", "all-distilroberta",
  "mpnet-base", "paraphrase", "sentence-transformers", "voyage", "m3e", "text2vec", "labse").source}`, "i");

/** What the name of a model says about it, or nothing. */
export function engineStatedKind(id: string): ModelKind | undefined {
  const bare = id.slice(id.lastIndexOf("/") + 1).toLowerCase();
  if (rerankFamilies.test(id)) return "rerank";
  if (embeddingFamilies.test(id)) return "embedding";
  if (textToSpeech.test(bare)) return "tts";
  if ((ENGINE_TRANSCRIPTION_MODELS as readonly string[]).includes(bare) || speechFamilies.test(bare)) return "speech";
  if ((ENGINE_IMAGE_CHAT_MODELS as readonly string[]).includes(bare)) return "chat";
  // Alibaba names its picture models after its film models (wan2.7-image).
  if (videoFamilies.test(bare) && !(word("image").test(bare) && !filmWords.test(bare))) return "video";
  return mediaGeneration.test(bare) || imageFamilies.test(bare) ? "image" : undefined;
}

/** Output modalities that name a job of their own (OpenRouter's words), rather than the form of a chat answer. */
const JOB_MODALITIES: Record<string, ModelKind> = {
  embeddings: "embedding", embedding: "embedding", rerank: "rerank", decisions: "decision", speech: "tts", transcription: "speech",
};
/** `gpt-image-2` only draws, although references list text among its outputs (its usage report). */
const DRAWS_ONLY = /(?:^|[/-])(?:chat)?gpt-image/i;

/**
 * What output modalities say. A job of its own (embeddings, rerank, decisions, speech, transcription) is that job.
 * Text output is chat, and chat that also gives pictures or film is that too. Audio without text is text to speech.
 */
export function kindsFromOutputModalities(output: readonly string[] | undefined, id = ""): ModelKind[] | undefined {
  if (!output?.length) return undefined;
  const values = output.map(value => value.toLowerCase());
  const jobs = [...new Set(values.flatMap(value => JOB_MODALITIES[value] ?? []))];
  const media: ModelKind[] = [...(values.includes("video") ? ["video" as const] : []), ...(values.includes("image") ? ["image" as const] : [])];
  if (values.includes("text") && !(DRAWS_ONLY.test(id) && media.includes("image"))) return ["chat", ...jobs, ...media];
  if (jobs.length || media.length) return [...jobs, ...media];
  return values.includes("audio") ? ["tts"] : undefined;
}

/** Kinds whose name decides before a reference's modalities: these list text among their outputs, as a chat model does. */
const NAMED_KINDS: readonly (ModelKind | undefined)[] = ["speech", "tts", "embedding", "rerank"];

/** Live voice and music models: no route serves them, so they are not offered. */
const NOT_OFFERED = /(?:^|[/-])(?:gpt-realtime|gpt-live|lyria|suno|musicgen|music-\d)|-realtime(?:-|$)|gemini-[\d.]+(?:-[a-z]+)*-live(?:-|$)/i;

/** OpenAI's models that do a second job besides chat, which its own model list does not say. */
const ALSO_BY_NAME: readonly [RegExp, ModelKind][] = [[/^(?:openai\/)?gpt-6-luna(?:-\d{4}-\d{2}-\d{2})?$/i, "decision"]];

export type KindEvidence = {
  id: string;
  /** What the person set for this model. */
  corrected?: readonly ModelKind[];
  /** What the provider itself says; an empty list is a job YouEye AI has no route for. */
  stated?: readonly ModelKind[];
  /** models.dev's type, as kinds; an empty list as above. */
  typed?: readonly ModelKind[];
  /** The reference catalog's output modalities. */
  outputModalities?: readonly string[];
  manifestKind?: unknown;
};

/**
 * A model's kinds, its main one first, or an empty list for one no route serves (live voice, music). In order: the
 * person's correction, what the provider says, models.dev's type, the name and the reference's output modalities (a
 * job of its own there, then a name that says transcription, speech, embeddings or re-ranking, then the form of the
 * answer, then a name that says pictures or film), the provider manifest; else chat. A model with an image or video
 * word in its name that also answers in text (gpt-5-image, gemini-2.5-flash-image) is a chat model first.
 */
export function resolveModelKinds(input: KindEvidence): ModelKind[] {
  if (input.corrected?.length) return [...input.corrected];
  const known = input.stated ?? input.typed;
  // A song or a live voice may also be listed with text among its outputs.
  if (known) return known[0] === "chat" && NOT_OFFERED.test(input.id) ? [] : [...known];
  const reference = kindsFromOutputModalities(input.outputModalities, input.id);
  if (reference && reference[0] !== "chat" && !["image", "video"].includes(reference[0]!)
    && input.outputModalities!.some(value => value.toLowerCase() in JOB_MODALITIES)) return reference;
  if (NOT_OFFERED.test(input.id)) return [];
  const named = engineStatedKind(input.id);
  if (named && NAMED_KINDS.includes(named)) return [named];
  const kinds = reference ?? (named ? [named] : undefined) ?? (isModelKind(input.manifestKind) ? [input.manifestKind] : ["chat" as const]);
  const also = kinds[0] === "chat" ? ALSO_BY_NAME.filter(([pattern]) => pattern.test(input.id)).map(([, kind]) => kind) : [];
  return [...new Set([...kinds, ...also])];
}

/** The Pointer route that serves each kind. */
export const MODEL_KIND_ROUTES: Record<ModelKind, string> = {
  chat: "/v1/chat/completions or /v1/responses",
  image: "/v1/images/generations",
  speech: "/v1/audio/transcriptions",
  tts: "/v1/audio/speech",
  video: "/v1/videos",
  embedding: "/v1/embeddings",
  rerank: "/v1/rerank",
  decision: "/v1/decisions",
};

const kindVerbs: Record<ModelKind, string> = {
  chat: "is a chat model", image: "makes images", speech: "transcribes speech", tts: "makes speech from text", video: "makes videos",
  embedding: "makes embeddings", rerank: "re-ranks documents", decision: "answers decision questions",
};

/** The screens' names of the jobs, as a refusal names a group's list. */
const LIST_NAMES: Record<ModelKind, string> = {
  chat: "Chat", image: "Images", video: "Video", speech: "Speech to text", tts: "Text to speech", embedding: "Embeddings",
  rerank: "Re-ranking", decision: "Decisions",
};

/**
 * Why `model` cannot be used on a route that serves `wanted`, naming the route that serves it. `can`: everything the
 * model does, when its group uses it for less.
 */
export function kindRefusal(model: string, kinds: readonly ModelKind[], wanted: ModelKind, can: readonly ModelKind[] = kinds): string | undefined {
  if (kinds.includes(wanted)) return undefined;
  if (can.includes(wanted)) return `${model} is not in this group's list for ${LIST_NAMES[wanted]}; add it there first`;
  const kind = kinds[0] ?? can[0] ?? "chat";
  return `${model} ${kindVerbs[kind]}; use ${MODEL_KIND_ROUTES[kind]}`;
}

/** Why a chat route refuses a model that does not chat, naming the route that serves it. */
export const chatRouteRefusal = (model: string, kinds: readonly ModelKind[], can?: readonly ModelKind[]) => kindRefusal(model, kinds, "chat", can);
