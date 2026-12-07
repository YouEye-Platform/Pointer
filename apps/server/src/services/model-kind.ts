/**
 * What a model makes: chat (text through the chat protocols), images, speech
 * (transcription), video, or tts (speech from text, which no route serves yet).
 * Derived data, recomputed at every catalog sync and kept in provider model
 * `raw_metadata` (no schema change).
 */
export const MODEL_KINDS = ["chat", "image", "speech", "video", "tts"] as const;
export type ModelKind = typeof MODEL_KINDS[number];

export function isModelKind(value: unknown): value is ModelKind {
  return typeof value === "string" && (MODEL_KINDS as readonly string[]).includes(value);
}

/** Read a stored kind; rows written before kinds existed are chat models. */
export function storedModelKind(raw: unknown): ModelKind {
  const kind = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as { kind?: unknown }).kind : undefined;
  return isModelKind(kind) ? kind : "chat";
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

const mediaGeneration = new RegExp(
  `(?:^|[/_-])(?:image|video)(?:[/_-]|$)|(?:^|[/_-])(?:${ENGINE_MEDIA_GENERATION_FAMILIES.join("|")})(?:[/_-]|$|\\d)`, "i");
const videoFamilies = /(?:^|[/_-])(?:video|sora|veo|kling|seedance|hailuo)(?:[/_-]|$|\d)/i;
// Speech means transcription (audio in, text out). Text-to-speech (text in, audio out) is its
// own kind: tts-1, gpt-4o-mini-tts, and self-hosted voices such as Kokoro.
const speechFamilies = /(?:^|[/_-])(?:whisper|transcribe|stt)(?:[/_-]|$|\d)/i;
const textToSpeech = /(?:^|[/_-])(?:tts|kokoro)(?:[/_-]|$|\d)/i;

/** What the engine's own model families say about an id, or nothing. */
export function engineStatedKind(id: string): ModelKind | undefined {
  const bare = id.slice(id.lastIndexOf("/") + 1).toLowerCase();
  if (textToSpeech.test(bare)) return "tts";
  if ((ENGINE_TRANSCRIPTION_MODELS as readonly string[]).includes(bare) || speechFamilies.test(bare)) return "speech";
  if ((ENGINE_IMAGE_CHAT_MODELS as readonly string[]).includes(bare)) return "chat";
  if (!mediaGeneration.test(bare)) return undefined;
  return videoFamilies.test(bare) ? "video" : "image";
}

/**
 * A model whose outputs hold no text makes that medium; text output (even with images or
 * audio) is chat. Audio output without text is text to speech.
 */
export function kindFromOutputModalities(output: readonly string[] | undefined): ModelKind | undefined {
  if (!output?.length) return undefined;
  const values = output.map(value => value.toLowerCase());
  if (values.includes("text")) return "chat";
  if (values.includes("video")) return "video";
  if (values.includes("image")) return "image";
  if (values.includes("audio")) return "tts";
  return undefined;
}

/**
 * Resolve a model's kind, in order: a transcription or text-to-speech model named as such, the
 * reference catalog's output modalities, the engine's id families, the provider
 * manifest; else chat. The reference comes before the id families: a model with
 * an image or video word in its id that also answers in text (gpt-5-image,
 * gemini-2.5-flash-image) is a chat model, and the engine serves it as one. A
 * transcription model outputs text too, so only its name decides it; a
 * text-to-speech name is just as plain.
 */
export function resolveModelKind(input: { id: string; outputModalities?: readonly string[]; manifestKind?: unknown }): ModelKind {
  const stated = engineStatedKind(input.id);
  if (stated === "speech" || stated === "tts") return stated;
  return kindFromOutputModalities(input.outputModalities)
    ?? stated
    ?? (isModelKind(input.manifestKind) ? input.manifestKind : undefined)
    ?? "chat";
}

/** The Pointer route that serves each media kind. */
export const MEDIA_KIND_ROUTES = {
  image: "/v1/images/generations",
  speech: "/v1/audio/transcriptions",
  video: "/v1/videos",
} as const satisfies Record<ServedMediaKind, string>;
/** The media kinds a Pointer route serves; text to speech is listed but not served yet. */
export type ServedMediaKind = Exclude<ModelKind, "chat" | "tts">;
/** Why no route takes a text-to-speech model. */
export const TTS_UNSERVED = "makes speech from text, which no route here serves yet";

const kindVerbs: Record<ServedMediaKind, string> = {
  image: "makes images", speech: "transcribes speech", video: "makes videos",
};

/** Why a chat route refuses a media model, naming the route that serves it. */
export function chatRouteRefusal(model: string, kind: ModelKind): string | undefined {
  if (kind === "chat") return undefined;
  if (kind === "tts") return `${model} ${TTS_UNSERVED}`;
  return `${model} ${kindVerbs[kind]}; use ${MEDIA_KIND_ROUTES[kind]}`;
}
