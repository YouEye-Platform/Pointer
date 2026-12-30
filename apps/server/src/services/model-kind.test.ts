import { describe, expect, test } from "bun:test";
import { kindRefusal, resolveModelKinds, storedModelKinds, type ModelKind } from "./model-kind";
import { typesFromCatalog } from "./model-types";

const words = (list: string) => list.trim().split(/\s+/);

/** Real model ids whose name alone says what they do. */
const NAMED: Record<Exclude<ModelKind, "chat" | "decision">, string[]> = {
  embedding: words(`text-embedding-3-small text-embedding-3-large text-embedding-ada-002 BAAI/bge-m3 bge-large-en-v1.5 nomic-embed-text
    nomic-embed-text:latest mxbai-embed-large snowflake-arctic-embed2 granite-embedding-107m-multilingual all-minilm all-minilm:l6-v2
    sentence-transformers/all-MiniLM-L6-v2 all-mini-lm-l6-v2 intfloat/multilingual-e5-large e5-large-v2 thenlper/gte-large gte-large-en-v1.5 voyage-3-large
    voyage-code-3 mistral-embed codestral-embed Qwen/Qwen3-Embedding-0.6B embeddinggemma gemini-embedding-001 cohere-embed-v3-english
    multi-qa-mpnet-base-dot-v1 paraphrase-multilingual`),
  rerank: words(`BAAI/bge-reranker-v2-m3 bge-reranker-base jina-reranker-v1-tiny-en jina-reranker-v2-base-multilingual cohere/rerank-v3.5
    rerank-english-v3.0 rerank-multilingual-v3.0 Qwen/Qwen3-Reranker-0.6B qwen3-reranker-4b voyage/rerank-2.5 rerank-2.5-lite
    mxbai-rerank-large-v1 cross-encoder/ms-marco-MiniLM-L-6-v2 amazon/rerank-v1 gte-reranker-modernbert-base nvidia/nemotron-3.5-rerank-8b`),
  image: words(`gpt-image-1 gpt-image-1-mini gpt-image-1.5 dall-e-2 dall-e-3 chatgpt-image-latest flux.1-dev flux.1-schnell black-forest-labs/FLUX.2-klein-4B
    stable-diffusion-3.5-large stable-diffusion-xl-base-1.0 sdxl sd3_medium sd-turbo stablediffusion dreamshaper qwen-image z-image-turbo
    imagen-4 bytedance/seedream-4.5 recraft/recraft-v2 grok-imagine-image wan2.7-image hidream-i1`),
  speech: words(`whisper-1 whisper-large-v3 whisper-large-v3-turbo whisper-tiny-q5_1 openai/whisper-large-v3 faster-whisper-large-v3 KBLab/kb-whisper-large
    gpt-4o-transcribe gpt-4o-mini-transcribe gpt-transcribe parakeet-tdt-0.6b-v3 moonshine-base sensevoice-small qwen3-asr-flash elevenlabs/scribe-v2
    spacexai/grok-stt microsoft/mai-transcribe-2`),
  tts: words(`tts-1 tts-1-hd gpt-4o-mini-tts kokoro kokoro:v1 hexgrad/Kokoro-82M piper-en_US-lessac-medium voice-en-us-amy-low chatterbox-turbo
    canopylabs/orpheus-v1-english bark xtts-v2 parler-tts-mini gemini-2.5-flash-preview-tts gemini-2.5-pro-tts microsoft/VibeVoice-1.5B qwen3-tts-1.7b
    outetts-0.3-500m`),
  video: words(`sora-2 sora-2-pro google/veo-3 veo-3.1-fast-generate-001 kling-v2-6 klingai/kling-v2.5-turbo-i2v bytedance/seedance-2.0 minimax/hailuo-3
    grok-imagine-video grok-imagine-video-1.5-lite alibaba/wan-v2.6-t2v wan2.2-t2v-a14b wan-2.1-i2v-14b ltx-video ltxv-13b hunyuanvideo cogvideox-5b mochi-1-preview`),
};
/** Real chat models whose names come close to those, by the kind they come close to. */
const CHATS: Record<Exclude<ModelKind, "chat">, string[]> = {
  embedding: words(`gemini-2.5-flash gemma3:4b gemma-3-270m-it-qat gemma3n:e4b granite-4.0-h-tiny granite3.3:8b codestral-latest codestral-2508 mistral-small-latest
    aion-3.0-mini fusion-mini doubao-seed-2.0-mini gpt-5-mini databricks-gemini-3-flash nemotron-mini smollm2:135m`),
  rerank: words(`command-a-03-2025 command-r7b-12-2024 command-r-plus-08-2024 command-a-reasoning-08-2025 cohere-command-a marco-o1 marco-o1:7b qwen3-4b
    qwen3:0.6b qwen3-coder-30b nemotron-3-nano-30b nemotron-3-super nvidia-nemotron-3.5-lightning llama-3.1-nemotron-70b-instruct mixtral-8x7b gpt-oss-20b`),
  image: words(`command-a-vision-07-2025 c4ai-aya-vision-32b deepseek-v4-flash-vision-exp doubao-1.5-vision-pro eu.mistral.pixtral-large-2502-v1:0 pixtral-12b
    llama3.2-vision llava:7b moondream minicpm-v qwen3-vl-8b-instruct qwen2.5-vl-72b-instruct gemma3:12b gemma-4-31b-sdft-heretic-rp gpt-4o big-pickle`),
  speech: words(`gpt-audio gpt-audio-mini gpt-4o-audio-preview gpt-4o-mini-audio-preview qwen-audio-3.1-understanding stepaudio-3-chat voxtral-small-latest
    voxtral-mini-3b-2507 qwen3-omni-flash qwen3.5-omni-plus qwen2.5-omni-7b nemotron3-omni-30b mimo-v2-omni-free phi-4-multimodal-instruct ultravox-v0_5 gemini-3-pro`),
  tts: words(`stepaudio-2.5-chat stepaudio-2-5-chat gpt-audio qwen-audio-3-1-understanding morph-v3-fast morph-v3-large morph-ergo gpt-5-nano claude-haiku-5-5
    llama-4-scout mistral-nemo kimi-k3 glm-5 olmo-3-7b lfm2-8b minimax-m2.1`),
  video: words(`qwen3-vl qwen3-vl-flash qwen-vl-max-2025-01-25 qwen3-omni-flash qwen3-5-omni-flash inkling inkling-2-mini nemotron-3-nano-omni nemotron-3.5-super-vl
    nemotron-nano-12b-v2-vl paddleocr-vl ling-3.0-flash-vl internvl3-8b glm-4.5v gemini-2.5-pro mechvl-4b-rl`),
  decision: words(`gpt-5.6-luna gpt-5.6-luna-pro gpt-6-luna-pro gpt-6-luna-fast gpt-6-luna-healthcare gpt-luna-latest gpt-6.3-astra gpt-6.2-cyber jev-router prism prism-core
    arc-sage-1.0 l3-8b-lunaris-v1 llama-guard-4-12b gpt-oss-safeguard-20b qwen3guard-gen-8b`),
};

describe("the name says what a model does", () => {
  for (const [kind, ids] of Object.entries(NAMED)) test(`${ids.length} ${kind} models`, () => {
    expect(ids.length).toBeGreaterThanOrEqual(15);
    expect(ids.filter(id => resolveModelKinds({ id }).join() !== kind)).toEqual([]);
  });
  for (const [kind, ids] of Object.entries(CHATS)) test(`${ids.length} chat models with names near ${kind} ones`, () => {
    expect(ids.length).toBeGreaterThanOrEqual(15);
    expect(ids.filter(id => resolveModelKinds({ id }).join() !== "chat")).toEqual([]);
  });
});

/** Decision models have no name in common: models.dev and OpenRouter say what they are. */
const DECISIONS = words(`@cf/cloudflare/clef @cf/cloudflare/clef-2 baseten/bison-1 baseten/joey-1 celeris/celeris-1.1-decision cicero cloudflare/clairic
  google/gemini-decision-1 heygen/heygen-decision-1 jev-1.16 langchain/raven-1:free levanto/sage2 liquid/d1.3-ultra metis microsoft/decision-1.1 convaiinnovations/laya`);
const catalog = { one: { models: {
  ...Object.fromEntries(DECISIONS.map(id => [id, { type: "decision", modalities: { output: ["text"] } }])),
  "bge-m3": { type: "embedding", modalities: { output: ["text"] } }, "BAAI/bge-reranker-v2-m3": { type: "reranking", modalities: { output: ["text"] } },
  "gemini-3-pro-image": { type: "image", modalities: { output: ["text", "image"] } }, "gpt-image-1.5": { type: "image", modalities: { output: ["text", "image"] } },
  "google/gemini-omni-1.1-flash": { type: "video", modalities: { output: ["text", "video"] } }, "fish-audio/s1": { type: "speech", modalities: { output: ["audio"] } },
  "openai/gpt-live-1": { type: "realtime", modalities: { output: ["text", "audio"] } }, "green-s": { type: "transcription", modalities: { output: ["text"] } },
  "krea-3": { type: "image", modalities: { output: ["image"] } }, "gpt-6-luna": { modalities: { output: ["text"] } },
} }, two: { models: { "krea-3": { type: "image" } } }, three: { models: { "krea-3": { type: "chat" }, "future": { type: "smell" } } } };

test("models.dev's type wins over its modalities, by the model's own id with any provider", () => {
  const types = typesFromCatalog(catalog);
  const kinds = (id: string) => resolveModelKinds({ id, typed: types[id.slice(id.lastIndexOf("/") + 1).toLowerCase().replace(/:free$/, "")] });
  for (const id of DECISIONS) expect([id, kinds(id)]).toEqual([id, ["decision"]]);
  expect(kinds("other/bge-m3")).toEqual(["embedding"]);
  expect(kinds("bge-reranker-v2-m3")).toEqual(["rerank"]);
  // A picture or film model that answers in text chats first; the gpt-image family only draws.
  expect(kinds("gemini-3-pro-image")).toEqual(["chat", "image"]);
  expect(kinds("gemini-omni-1.1-flash")).toEqual(["chat", "video"]);
  expect(kinds("gpt-image-1.5")).toEqual(["image"]);
  expect(kinds("s1")).toEqual(["tts"]);
  expect(kinds("green-s")).toEqual(["speech"]);
  expect(kinds("gpt-live-1")).toEqual([]);
  // Most of the providers that list a model decide.
  expect(kinds("krea-3")).toEqual(["image"]);
  expect(types.future).toBeUndefined();
  expect(types["gpt-6-luna"]).toBeUndefined();
});

test("a provider that gives a model no type says it chats; of as many who do and do not, the type is right", () => {
  const listed = (id: string, untyped: number, typed: number) => Array.from({ length: untyped + typed }, (_, index) =>
    ({ models: { [index % 2 ? `maker/${id}` : id]: { ...(index < untyped ? {} : { type: "transcription" }), modalities: { output: ["text"] } } } }));
  const kinds = (untyped: number, typed: number) => {
    const typedAs = typesFromCatalog(Object.fromEntries(listed("some-model", untyped, typed).map((provider, index) => [`p${index}`, provider])))["some-model"];
    return resolveModelKinds({ id: "some-model", typed: typedAs });
  };
  expect(kinds(5, 1)).toEqual(["chat"]);
  expect(kinds(2, 2)).toEqual(["speech"]);
  expect(kinds(1, 2)).toEqual(["speech"]);
  // What nobody gives a type is not kept: its name may say more.
  expect(typesFromCatalog({ p: { models: { "bge-m3": {} } } })).toEqual({});
});

test("the order: a correction, the provider, models.dev, the name, chat", () => {
  const all = { id: "nomic-embed-text", corrected: ["rerank" as const], stated: ["tts" as const], typed: ["image" as const] };
  expect(resolveModelKinds(all)).toEqual(["rerank"]);
  expect(resolveModelKinds({ ...all, corrected: undefined })).toEqual(["tts"]);
  expect(resolveModelKinds({ ...all, corrected: undefined, stated: undefined })).toEqual(["image"]);
  expect(resolveModelKinds({ id: all.id })).toEqual(["embedding"]);
  expect(resolveModelKinds({ id: "my-own-model" })).toEqual(["chat"]);
});

test("gpt-6-luna chats and decides", () => {
  for (const id of ["gpt-6-luna", "openai/gpt-6-luna", "gpt-6-luna-2026-11-04"]) expect(resolveModelKinds({ id })).toEqual(["chat", "decision"]);
  // The provider that lists the decisions as a model of their own says so.
  expect(resolveModelKinds({ id: "openai/gpt-6-luna", stated: ["chat"] })).toEqual(["chat"]);
  expect(resolveModelKinds({ id: "openai/gpt-6-luna-decisions", outputModalities: ["decisions"] })).toEqual(["decision"]);
});

test("live voice and music are not offered, whatever text they also give", () => {
  for (const id of words("gpt-realtime gpt-realtime-2 gpt-4o-realtime-preview gpt-live-1 gemini-3.1-flash-live-preview google/lyria-3-pro-preview"))
    expect([id, resolveModelKinds({ id })]).toEqual([id, []]);
  expect(resolveModelKinds({ id: "google/lyria-4", stated: ["chat"] })).toEqual([]);
  // One that also transcribes files stays.
  expect(resolveModelKinds({ id: "gpt-realtime-whisper", typed: ["speech"] })).toEqual(["speech"]);
});

test("stored kinds: rows from before stay chat, unknown words are left out", () => {
  expect(storedModelKinds(null)).toEqual(["chat"]);
  expect(storedModelKinds({ kind: "image" })).toEqual(["image"]);
  expect(storedModelKinds({ kind: "chat", alsoKinds: ["decision", "chat", "smell"] })).toEqual(["chat", "decision"]);
  expect(kindRefusal("luna", ["chat", "decision"], "decision")).toBeUndefined();
  expect(kindRefusal("luna", ["chat", "decision"], "image")).toBe("luna is a chat model; use /v1/chat/completions or /v1/responses");
});
