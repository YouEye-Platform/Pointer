import { afterAll, expect, test } from "bun:test";
import { listFingerprint, readProviderModels, statedKinds } from "./provider-models";
import type { RelayConnection } from "./relay";

const servers: Bun.Server<undefined>[] = [];
afterAll(() => { for (const server of servers) server.stop(true); });

/** A model server on the owner's network: what it answers by path, and what it was asked. */
function server(routes: Record<string, (body: Record<string, unknown>) => unknown>) {
  const asked: string[] = [];
  const running = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) {
    const { pathname } = new URL(request.url);
    asked.push(`${request.method} ${pathname}`);
    const answer = routes[pathname]?.(request.method === "POST" ? await request.json() as Record<string, unknown> : {});
    return answer instanceof Response ? answer : answer === undefined ? new Response("no such route", { status: 404 }) : Response.json(answer);
  } });
  servers.push(running);
  const connection: RelayConnection = { name: "home", owner: "person", baseUrl: `http://127.0.0.1:${running.port}/v1`, keys: [], headers: {}, allowPrivateNetwork: true, app: false, engineVideo: false };
  return { asked, connection };
}
const list = (...ids: string[]) => () => ({ object: "list", data: ids.map(id => ({ id, object: "model" })) });
const kinds = async (connection: RelayConnection) => Object.fromEntries((await readProviderModels(connection))!.map(model => [model.id, model.kinds]));

test("LocalAI says what each model does in its list of capabilities; its other jobs count before chat", async () => {
  const { connection } = server({
    "/v1/models": list("chat", "embed", "rank", "decide", "voice", "ears", "paint", "film", "detector", "silent"),
    "/v1/models/capabilities": () => ({ data: [
      { id: "chat", capabilities: ["chat", "completion", "tokenize"] }, { id: "embed", capabilities: ["chat", "embeddings"] },
      { id: "rank", capabilities: ["chat", "rerank"] }, { id: "decide", capabilities: ["chat", "decisions", "completion"] },
      { id: "voice", capabilities: ["tts"] }, { id: "ears", capabilities: ["transcript"] }, { id: "paint", capabilities: ["chat", "image"] },
      { id: "film", capabilities: ["video"] }, { id: "detector", capabilities: ["detection"] }, { id: "elsewhere", capabilities: ["chat"] },
    ] }),
  });
  expect(await kinds(connection)).toEqual({ chat: ["chat"], embed: ["embedding"], rank: ["rerank"], decide: ["decision"], voice: ["tts"],
    ears: ["speech"], paint: ["image"], film: ["video"], detector: [], silent: undefined });
});

test("a second list that fails once keeps what it said before", async () => {
  let up = true;
  const { connection } = server({ "/v1/models": list("a"), "/v1/models/capabilities": () =>
    up ? { data: [{ id: "a", capabilities: ["embeddings"] }] } : new Response("starting", { status: 503 }) });
  const before = await readProviderModels(connection);
  up = false;
  expect(listFingerprint((await readProviderModels(connection))!)).toBe(listFingerprint(before!));
  expect(await kinds(connection)).toEqual({ a: ["embedding"] });
});

test("Ollama is asked about each model once", async () => {
  const said: Record<string, string[]> = { "nomic-embed-text:latest": ["embedding"], "gemma3:4b": ["completion", "vision"], "gemma4:e4b": ["completion", "audio", "tools"] };
  let fetched = 1;
  const { connection, asked } = server({
    "/v1/models": () => ({ data: Object.keys(said).map(id => ({ id, object: "model", owned_by: "library", created: id === "gemma3:4b" ? fetched : 1 })) }),
    "/api/show": body => ({ capabilities: said[String(body.model)] }),
  });
  const expected = { "nomic-embed-text:latest": ["embedding"], "gemma3:4b": ["chat"], "gemma4:e4b": ["chat"] };
  expect(await kinds(connection)).toEqual(expected as never);
  expect(await kinds(connection)).toEqual(expected as never);
  expect(asked.filter(path => path === "POST /api/show")).toHaveLength(3);
  // The same name fetched again can be another model.
  said["gemma3:4b"] = ["embedding"]; fetched = 2;
  expect(await kinds(connection)).toEqual({ ...expected, "gemma3:4b": ["embedding"] } as never);
  expect(asked.filter(path => path === "POST /api/show")).toHaveLength(4);
});

test("LiteLLM names each model's mode", async () => {
  const { connection } = server({
    "/v1/models": list("fast", "search", "order", "ears", "voice", "paint", "guard"),
    "/v1/model/info": () => ({ data: [["fast", "chat"], ["search", "embedding"], ["order", "rerank"], ["ears", "audio_transcription"], ["voice", "audio_speech"],
      ["paint", "image_generation"], ["guard", "moderation"]].map(([model_name, mode]) => ({ model_name, model_info: { mode } })) }),
  });
  expect(await kinds(connection)).toEqual({ fast: ["chat"], search: ["embedding"], order: ["rerank"], ears: ["speech"], voice: ["tts"], paint: ["image"], guard: [] });
});

test("a plain list says nothing about kinds; one that does not answer, or is no list, is not a list", async () => {
  const plain = server({ "/v1/models": list("one", "two") });
  expect(await kinds(plain.connection)).toEqual({ one: undefined, two: undefined });
  const busy = server({ "/v1/models": () => new Response("", { status: 503 }) });
  expect(await readProviderModels(busy.connection)).toBeUndefined();
  const other = server({ "/v1/models": () => ({ error: "no" }) });
  expect(await readProviderModels(other.connection)).toBeUndefined();
  expect(await readProviderModels({ ...plain.connection, baseUrl: "http://127.0.0.1:1/v1" })).toBeUndefined();
  // Any key is refused: that is no empty list.
  const locked = server({ "/v1/models": () => new Response("{}", { status: 401 }) });
  expect(await readProviderModels(locked.connection)).toBeUndefined();
});

test("the words of other providers", () => {
  const openRouter = (...output: string[]) => statedKinds({ id: "x", architecture: { output_modalities: output } });
  expect(openRouter("text")).toEqual(["chat"]);
  expect(openRouter("embeddings")).toEqual(["embedding"]);
  expect(openRouter("rerank")).toEqual(["rerank"]);
  expect(openRouter("decisions")).toEqual(["decision"]);
  expect(openRouter("speech")).toEqual(["tts"]);
  expect(openRouter("transcription")).toEqual(["speech"]);
  expect(openRouter("image", "text")).toEqual(["chat", "image"]);
  expect(openRouter("video")).toEqual(["video"]);
  // Together and Hugging Face.
  expect(statedKinds({ id: "x", type: "audio" })).toEqual(["tts"]);
  expect(statedKinds({ id: "x", type: "rerank" })).toEqual(["rerank"]);
  expect(statedKinds({ id: "x", type: "model" })).toBeUndefined();
  expect(statedKinds({ id: "x", task: "feature-extraction" })).toEqual(["embedding"]);
  // Mistral: a chat model that also hears stays a chat model.
  expect(statedKinds({ id: "x", capabilities: { completion_chat: true, audio_transcription: true } })).toEqual(["chat"]);
  expect(statedKinds({ id: "x", capabilities: { completion_chat: false, audio_transcription: true } })).toEqual(["speech"]);
  expect(statedKinds({ id: "x", capabilities: { completion_chat: false } })).toBeUndefined();
  // A chat model that takes pictures in.
  expect(statedKinds({ id: "x", capabilities: ["chat", "image", "video"] })).toEqual(["chat"]);
});

test("the fingerprint follows the models and their kinds, not their order", () => {
  const one = listFingerprint([{ id: "a" }, { id: "b", kinds: ["image"] }]);
  expect(listFingerprint([{ id: "b", kinds: ["image"], name: "B" }, { id: "a" }])).toBe(one);
  expect(listFingerprint([{ id: "a" }, { id: "b" }])).not.toBe(one);
  expect(listFingerprint([{ id: "a" }])).not.toBe(one);
});
