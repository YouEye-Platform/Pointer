import { isDefaultModel } from "./model-resolution";
import { connectionVendor } from "./provider-vendor";
import { parseJson, readAnswer } from "./relay-answer";
import { relayFetch, relayUrl, type RelayConnection } from "./relay";

/**
 * The voices of a text-to-speech model: what its provider's model list says, else what the provider answers at
 * `/audio/voices`, where local speech servers list them; OpenAI has no list to ask.
 */

export type Voice = { id: string; name: string };

const OPENAI_VOICES = ["alloy", "ash", "ballad", "cedar", "coral", "echo", "fable", "marin", "nova", "onyx", "sage", "shimmer", "verse"];
const MAX_VOICES = 500;
const KEEP_MS = 5 * 60_000;
const asked = new Map<string, { voices: Voice[]; at: number }>();

const text = (value: unknown) => typeof value === "string" && value.trim() && value.length <= 200 ? value.trim() : undefined;

/** `{voices: ["af_sky"]}`, `{voices: [{id, name}]}`, `{data: [{model, voices: [{name}]}]}` and a bare list are all in use. */
export function voiceList(value: unknown): Voice[] {
  const body = value && typeof value === "object" ? value as { voices?: unknown; data?: unknown } : {};
  const rows = [value, body.voices, body.data].find(Array.isArray) as unknown[] | undefined;
  const voices = (rows ?? []).flatMap((row): Voice[] => {
    const plain = text(row);
    if (plain) return [{ id: plain, name: plain }];
    if (!row || typeof row !== "object") return [];
    const entry = row as Record<string, unknown>;
    if (Array.isArray(entry.voices)) return voiceList(entry.voices);
    const id = text(entry.id) ?? text(entry.voice_id) ?? text(entry.voice) ?? text(entry.name);
    return id ? [{ id, name: text(entry.name) ?? id }] : [];
  });
  return [...new Map(voices.map(voice => [voice.id, voice])).values()].slice(0, MAX_VOICES);
}

export async function modelVoices(connection: RelayConnection, model: string, listed: readonly string[] | null, signal?: AbortSignal): Promise<Voice[]> {
  if (listed?.length) return listed.map(id => ({ id, name: id }));
  if (connectionVendor(connection) === "openai") return OPENAI_VOICES.map(id => ({ id, name: id }));
  const key = JSON.stringify([connection.owner, connection.name, connection.baseUrl, model]);
  const known = asked.get(key);
  if (known && Date.now() - known.at < KEEP_MS) return known.voices;
  let voices: Voice[] = [];
  try {
    const response = await relayFetch(connection, `${relayUrl(connection.baseUrl, "/audio/voices")}?model=${encodeURIComponent(model)}`,
      { method: "GET", accept: "application/json", headerTimeoutMs: 8_000, signal });
    if (response.ok) voices = voiceList(parseJson(await readAnswer(response, 1024 * 1024, 8_000)));
    else await response.body?.cancel();
  } catch { return known?.voices ?? []; }
  if (asked.size >= 500) asked.clear();
  asked.set(key, { voices, at: Date.now() });
  return voices;
}

/**
 * The voice to send for the one a request names: its own when the model has it (or nobody knows the model's voices),
 * else the group's voice for the model, else the model's first. Apps have a voice of another provider written in.
 */
export function chosenVoice(requested: string | undefined, own: string | null, voices: readonly Voice[]): string | undefined {
  const fallback = own ?? voices[0]?.id;
  if (isDefaultModel(requested)) return fallback;
  const match = voices.find(voice => voice.id.toLowerCase() === requested!.trim().toLowerCase());
  return match?.id ?? (voices.length ? fallback : requested);
}
