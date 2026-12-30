import { Hono } from "hono";
import { apiKeyMiddleware } from "../middleware/api-key";
import { recordEmbeddingUse } from "../services/embedding-uses";
import { characters, heardSeconds, wavSeconds } from "../services/usage-amount";
import { chosenVoice, modelVoices } from "../services/voices";
import type { InferenceEnv } from "./inference";
import { MiB, readJsonBody, relayAnswer, relayFail, relayForm, relayJson, relayLimit, relayTarget, type RelayContext } from "./relay-core";

/**
 * The routes Pointer answers by itself, through the relay (services/relay.ts): embeddings and speech. Each takes the
 * same API key and group checks as the chat routes, and only a model of its own kind from the key's group. None of
 * them starts an engine or takes one of the engine places.
 */
const app = new Hono<InferenceEnv>();

export const RELAY_BODY_LIMITS = { embedding: 32 * MiB, speech: 32 * MiB, tts: 2 * MiB } as const;
export const AUDIO_FILE_MAX_BYTES = 25_000_000;

async function embeddings(c: RelayContext) {
  const body = await readJsonBody(c);
  if (body instanceof Response) return body;
  if (body.input === undefined || body.input === null || body.input === "" || (Array.isArray(body.input) && !body.input.length))
    return relayFail(c, 400, "invalid_request", "An input is required: a text, or a list of texts");
  const target = await relayTarget(c, body.model, "embedding");
  if (target instanceof Response) return target;
  const answer = await relayAnswer(c, target, "/embeddings", relayJson(target, body));
  if (answer.ok) void recordEmbeddingUse({ instanceId: target.usage.instanceId!, providerId: target.route.providerId, model: target.route.providerModelId });
  return answer;
}

async function speech(c: RelayContext) {
  const body = await readJsonBody(c);
  if (body instanceof Response) return body;
  if (typeof body.input !== "string" || !body.input.trim()) return relayFail(c, 400, "invalid_request", "An input is required: the text to speak");
  // OpenAI takes a voice as a name, or as {id} for a custom one, which goes on as it is.
  if (body.voice !== undefined && body.voice !== null && typeof body.voice !== "string" && typeof body.voice !== "object")
    return relayFail(c, 400, "invalid_request", "The voice must be a name");
  const target = await relayTarget(c, body.model, "tts");
  if (target instanceof Response) return target;
  const { voice: requested, ...rest } = body, text = body.input;
  const quantity = () => characters(text);
  if (requested && typeof requested === "object") return relayAnswer(c, target, "/audio/speech", relayJson(target, body), { quantity });
  const voices = await modelVoices(target.connection, target.model, target.route.voices, c.req.raw.signal);
  const voice = chosenVoice(requested as string | undefined, target.route.voice, voices);
  const own = target.route.voice;
  // Nobody knows this model's voices, so the caller's goes first and the group's own is there when it is refused.
  const instead = !voices.length && own && voice !== own ? relayJson(target, { ...rest, voice: own }) : undefined;
  return relayAnswer(c, target, "/audio/speech", relayJson(target, voice ? { ...rest, voice } : rest), { instead, quantity });
}

/** The voices an app can name for a text-to-speech model, the group's own choice first. */
async function voices(c: RelayContext) {
  const target = await relayTarget(c, c.req.query("model"), "tts");
  if (target instanceof Response) return target;
  const known = await modelVoices(target.connection, target.model, target.route.voices, c.req.raw.signal);
  return c.json({ voices: [{ id: "default", name: "Default" }, ...known.filter(voice => voice.id !== "default")] });
}

async function transcription(c: RelayContext) {
  if (!/^multipart\/form-data\b/i.test(c.req.header("content-type") ?? ""))
    return relayFail(c, 400, "invalid_request", "Expected multipart/form-data with file and model");
  let form: FormData;
  try { form = await c.req.formData(); } catch { return relayFail(c, 400, "invalid_request", "The multipart body could not be read"); }
  const model = form.get("model") ?? undefined;
  if (model instanceof File) return relayFail(c, 400, "invalid_request", "The model must be a name");
  const file = form.get("file");
  if (!(file instanceof File) || file.size > AUDIO_FILE_MAX_BYTES)
    return relayFail(c, file instanceof File ? 413 : 400, "invalid_request", `An audio file of at most ${AUDIO_FILE_MAX_BYTES / 1_000_000} MB is required`);
  const target = await relayTarget(c, model, "speech");
  if (target instanceof Response) return target;
  const recorded = await wavSeconds(file);
  return relayAnswer(c, target, "/audio/transcriptions", await relayForm(target, form), { quantity: answer => heardSeconds(answer) ?? recorded });
}

// Each route checks the key itself, once (see routes/inference.ts).
app.post("/embeddings", apiKeyMiddleware, relayLimit(RELAY_BODY_LIMITS.embedding), embeddings);
app.post("/audio/speech", apiKeyMiddleware, relayLimit(RELAY_BODY_LIMITS.tts), speech);
app.get("/audio/voices", apiKeyMiddleware, voices);
app.post("/audio/transcriptions", apiKeyMiddleware, relayLimit(RELAY_BODY_LIMITS.speech), transcription);

export default app;
