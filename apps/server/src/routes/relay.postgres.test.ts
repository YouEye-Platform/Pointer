import { afterAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import { enginePool } from "../services/engine";
import { forgetCoolingKeys } from "../services/relay";
import { drainUsageWrites } from "../services/usage-telemetry";
import { groupJobModels } from "../services/group-job-models";
import { relayPerson, standInProvider } from "./relay-test-fixture";

const check = process.env.POINTER_ENGINE_POSTGRES_TEST === "1" ? test : test.skip;
const stops: (() => unknown)[] = [];
afterAll(async () => { await drainUsageWrites(); await enginePool.stop(); for (const stop of stops) await stop(); });

const vectors = (input: unknown) => Response.json({ object: "list", model: "whatever", usage: { prompt_tokens: 6, total_tokens: 6 },
  data: (Array.isArray(input) ? input : [input]).map((_, index) => ({ object: "embedding", index, embedding: [0.1, 0.2] })) });
const reply = Response.json({ id: "chatcmpl-1", object: "chat.completion", created: 1, model: "writer",
  choices: [{ index: 0, message: { role: "assistant", content: "hello" }, finish_reason: "stop" }], usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } });

check("embeddings and speech answer through the relay, by the group's own lists", async () => {
  let refuse = 0;
  const provider = standInProvider({ writer: "chat", "finder-small": "embedding", "voice-one": "tts", "voice-two": "tts", ears: "speech" }, call => {
    if (refuse) return Response.json({ error: { message: "no such key sk-secret" } }, { status: refuse });
    if (call.path === "/v1/embeddings") return vectors(call.json.input);
    if (call.path === "/v1/audio/voices") return call.search.includes("voice-one") ? Response.json({ data: [{ model: "voice-one", voices: [{ name: "amy" }, { name: "joe" }] }] })
      : new Response("", { status: 404 });
    if (call.path === "/v1/audio/speech") return call.json.voice === "nobody" ? Response.json({ error: "voice not found" }, { status: 500 })
      : new Response("sound", { headers: { "content-type": "audio/wav" } });
    if (call.path === "/v1/audio/transcriptions") return Response.json({ text: "hello" });
    if (call.path === "/v1/chat/completions") return reply.clone();
  });
  stops.push(provider.stop);
  // The embedding model comes first: it is still never the default of a chat.
  const person = await relayPerson("relay", provider.origin, { group: ["finder-small", "writer", "voice-one", "voice-two", "ears"] });
  const last = () => provider.calls.at(-1)!;

  // An embedding model is named by the provider's own id, whatever it is called in the group.
  const listed = await (await person.ask("/v1/models")).json() as { data: { id: string; kind: string }[] };
  expect(listed.data.find(row => row.kind === "embedding")?.id).toBe("finder-small");
  const embedded = await person.ask("/v1/embeddings", { model: "finder-small", input: ["a", "b"], user: "alice" });
  expect(embedded.status).toBe(200);
  expect((await embedded.json() as any).data).toHaveLength(2);
  expect(last().json).toMatchObject({ model: "finder-small", input: ["a", "b"] });
  expect(last().json.user).not.toBe("alice");
  expect(last().headers.get("authorization")).toBe("Bearer fixture-key");
  // There is no default: another model's vectors cannot be compared with an app's own.
  for (const body of [{ input: "a" }, { model: "default", input: "a" }]) {
    const answer = await person.ask("/v1/embeddings", body);
    expect([answer.status, (await answer.json() as any).error.code]).toEqual([400, "model_required"]);
  }
  expect((await person.ask("/v1/embeddings", { model: "finder-small" })).status).toBe(400);
  expect((await person.ask("/v1/embeddings", { model: "writer", input: "a" })).status).toBe(400);
  expect((await person.ask("/v1/embeddings", { model: "elsewhere", input: "a" })).status).toBe(404);
  for (const model of ["default", "utility"])
    expect((await person.ask("/v1/chat/completions", { model, messages: [{ role: "user", content: "hi" }] })).status).toBe(200);
  expect(last().json.model).toBe("writer");

  // Speech: the first voice model answers `default` and no model at all; its own voices are known.
  const speak = async (body: object) => { const answer = await person.ask("/v1/audio/speech", { input: "Good morning", ...body }); return { status: answer.status, text: await answer.text() }; };
  expect(await speak({})).toEqual({ status: 200, text: "sound" });
  expect(last().json).toMatchObject({ model: "voice-one", voice: "amy" });
  await speak({ model: "default", voice: "JOE", response_format: "wav" });
  expect(last().json).toMatchObject({ model: "voice-one", voice: "joe", response_format: "wav" });
  await speak({ voice: "alloy" });
  expect(last().json.voice).toBe("amy");
  const entries = (await person.group()).entries as { id: string; rawModelId: string; kinds: string[] }[];
  const entry = (id: string) => entries.find(row => row.rawModelId === id)!;
  await person.own(`/api/groups/${person.groupId}/entries/${entry("voice-one").id}`, "PUT", { voice: "joe" });
  await speak({ voice: "alloy" });
  expect(last().json.voice).toBe("joe");
  expect(await (await person.ask("/v1/audio/voices")).json()).toEqual({ voices: [{ id: "default", name: "Default" }, { id: "amy", name: "amy" }, { id: "joe", name: "joe" }] });
  // Nobody knows the second model's voices: the one asked for goes first, the group's own when it is refused.
  await speak({ model: "voice-two", voice: "alloy" });
  expect(last().json).toMatchObject({ model: "voice-two", voice: "alloy" });
  expect((await speak({ model: "voice-two", voice: "nobody" })).status).toBe(502);
  await person.own(`/api/groups/${person.groupId}/entries/${entry("voice-two").id}`, "PUT", { voice: "greta" });
  expect((await speak({ model: "voice-two", voice: "nobody" })).status).toBe(200);
  expect(last().json.voice).toBe("greta");
  // Another model moved to the front of its list is the default from then on; the chat list keeps its order.
  await person.own(`/api/groups/${person.groupId}/entries/reorder`, "PUT", { kind: "tts", entryIds: [entry("voice-two").id, entry("voice-one").id] });
  await speak({});
  expect(last().json.model).toBe("voice-two");

  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(8)], { type: "audio/wav" }), "a.wav");
  expect(await (await person.ask("/v1/audio/transcriptions", form)).json()).toMatchObject({ text: "hello" });
  expect(last().form!.get("model")).toBe("ears");
  const header = new DataView(new ArrayBuffer(44 + 24_000)), tag = (at: number, text: string) => [...text].forEach((letter, index) => header.setUint8(at + index, letter.charCodeAt(0)));
  tag(0, "RIFF"); tag(8, "WAVE"); tag(12, "fmt "); header.setUint32(16, 16, true); header.setUint32(28, 8_000, true); tag(36, "data"); header.setUint32(40, 24_000, true);
  form.set("file", new Blob([header.buffer], { type: "audio/wav" }), "b.wav");
  expect((await person.ask("/v1/audio/transcriptions", form)).status).toBe(200);

  // The provider's refusals: the connection's key is not the caller's, and what it said about it stays here.
  refuse = 401;
  const refused = await person.ask("/v1/embeddings", { model: "finder-small", input: "a" });
  const said = await refused.text();
  expect(refused.status).toBe(502);
  expect(said).toContain("provider_key_refused");
  expect(said).not.toContain("sk-secret");
  refuse = 0;
  forgetCoolingKeys();

  // The app that searched with the model is named beside it, also to whoever would remove it.
  expect((await person.group()).entries.find((row: any) => row.rawModelId === "finder-small").searchApps).toMatchObject([{ name: "Notes" }]);
  await drainUsageWrites();
  const usage = await db.select().from(schema.usageLogs).where(eq(schema.usageLogs.instanceId, person.instance.id)).orderBy(schema.usageLogs.createdAt);
  expect(usage.some(row => row.modelId === "studio/finder-small" && row.inputTokens === 6 && row.statusCode === 200 && row.kind === "embedding" && row.unit === "tokens")).toBe(true);
  const spoken = usage.filter(row => row.kind === "tts" && row.outcome === "success");
  expect(new Set(spoken.map(row => `${row.unit} ${row.quantity} ${row.costStatus}`))).toEqual(new Set(["characters 12 unknown"]));
  // Three seconds of sound by the file's own header; nobody said how long the first file was.
  expect(usage.filter(row => row.kind === "speech").map(row => [row.unit, row.quantity])).toEqual([["seconds", null], ["seconds", "3"]]);
  expect(usage.filter(row => row.kind === "chat")).toHaveLength(2);

  // A paused connection is not used, by any route.
  await person.own("/api/connections/providers?name=studio", "PATCH", { disabled: true });
  const before = provider.calls.length;
  for (const answer of [await person.ask("/v1/embeddings", { model: "finder-small", input: "a" }), await person.ask("/v1/audio/speech", { input: "a" })])
    expect([403, 404]).toContain(answer.status);
  expect(provider.calls.length).toBe(before);
}, 120_000);

check("fifty embedding requests answer while two other people's chats hold both engine places", async () => {
  let free!: () => void;
  const held = new Promise<void>(resolve => { free = resolve; });
  let chats = 0;
  const provider = standInProvider({ writer: "chat", "finder-small": "embedding" }, async call => {
    if (call.path === "/v1/embeddings") return vectors(call.json.input);
    if (call.path !== "/v1/chat/completions") return new Response("", { status: 404 });
    chats++;
    await held;
    return reply.clone();
  });
  stops.push(provider.stop);
  const indexer = await relayPerson("indexer", provider.origin);
  // The last two people keep their engines from setting up.
  const chatters = [await relayPerson("chat-one", provider.origin), await relayPerson("chat-two", provider.origin)];
  const answers = chatters.map(person => person.ask("/v1/chat/completions", { model: "default", messages: [{ role: "user", content: "hi" }] }));
  for (let tries = 0; tries < 200 && chats < 2; tries++) await Bun.sleep(50);
  expect(chats).toBe(2);
  const embedded = await Promise.all(Array.from({ length: 50 }, (_, index) => indexer.ask("/v1/embeddings", { model: "finder-small", input: `text ${index}` })));
  expect(embedded.map(answer => answer.status)).toEqual(Array(50).fill(200));
  free();
  expect((await Promise.all(answers)).map(answer => answer.status)).toEqual([200, 200]);
}, 120_000);

check("an app and the Control Panel read what a group does per job", async () => {
  const provider = standInProvider({ writer: "chat", second: "chat", "finder-small": "embedding", painter: "image", ears: "speech", mouth: "tts", camera: "video",
    sorter: "rerank", judge: "decision" }, () => reply.clone());
  stops.push(provider.stop);
  const person = await relayPerson("jobs", provider.origin, { group: ["finder-small", "second", "writer", "painter", "ears", "mouth", "camera", "sorter", "judge"] });
  const entries = (await person.group()).entries as { id: string; rawModelId: string }[];
  const entry = (id: string) => entries.find(row => row.rawModelId === id)!.id;
  await person.own(`/api/groups/${person.groupId}/entries/${entry("painter")}`, "PUT", { alias: "House painter" });
  await person.own(`/api/groups/${person.groupId}/entries/${entry("finder-small")}`, "PUT", { alias: "Finder" });
  const jobs = async () => (await groupJobModels(person.owner, [person.groupId])).get(person.groupId)!;

  const said = await jobs();
  expect(said.map(job => job.kind)).toEqual(["chat", "image", "speech", "video", "tts", "embedding", "rerank", "decision"]);
  expect(said[0]!.models.map(model => model.model)).toEqual(["Second", "Writer"]);
  expect(said[1]!.models).toEqual([{ model: "House painter", name: "House painter", provider: "studio" }]);
  expect(said[5]!.models).toEqual([{ model: "finder-small", name: "Finder", provider: "studio" }]);

  // The names are those of the app's own list, which says the same in LiteLLM's words at both of its addresses.
  const listed = (await (await person.ask("/v1/models")).json() as any).data as { id: string }[];
  expect(said.flatMap(job => job.models.map(model => model.model)).sort()).toEqual(listed.map(row => row.id).sort());
  for (const path of ["/v1/model/info", "/model/info"]) {
    const answer = await person.ask(path);
    expect(answer.status).toBe(200);
    const rows = (await answer.json() as any).data as { model_name: string; litellm_params: object; model_info: { mode: string } }[];
    expect(Object.fromEntries(rows.map(row => [row.model_name, row.model_info.mode]))).toEqual({ "finder-small": "embedding", Second: "chat", Writer: "chat",
      "House painter": "image_generation", Ears: "audio_transcription", Mouth: "audio_speech", Camera: "video_generation", Sorter: "rerank", Judge: "decisions" });
    expect((await person.app(path, {}, "ptr_nobody")).status).toBe(401);
  }

  // Switched off, or its connection off: not there.
  await person.own(`/api/groups/${person.groupId}/entries/${entry("second")}`, "PUT", { enabled: false });
  expect((await jobs())[0]!.models.map(model => model.model)).toEqual(["Writer"]);
  await db.update(schema.providerAccounts).set({ status: "disabled" }).where(eq(schema.providerAccounts.id, person.account.id));
  expect(await jobs()).toEqual([]);
  expect((await groupJobModels("somebody-else", [person.groupId])).get(person.groupId)).toEqual([]);
  expect((await groupJobModels(person.owner, [])).size).toBe(0);
}, 60_000);

check("a speech whose listener leaves is one record, and a rule takes a model that also does something else", async () => {
  const provider = standInProvider({ writer: "chat", mixed: "both", mouth: "tts" }, call => call.path === "/v1/audio/speech"
    ? new Response(new ReadableStream({ async pull(controller) { controller.enqueue(new Uint8Array(8)); await Bun.sleep(20); } }), { headers: { "content-type": "audio/wav" } })
    // A rule asks for a stream.
    : new Response([{ choices: [{ index: 0, delta: { role: "assistant", content: "hello" }, finish_reason: "stop" }] }, { choices: [], usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } }]
      .map(part => `data: ${JSON.stringify({ id: "chatcmpl-1", object: "chat.completion.chunk", created: 1, model: "writer", ...part })}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } }));
  stops.push(provider.stop);
  const person = await relayPerson("leaver", provider.origin, { group: ["writer", "mouth"] });
  await person.add("mixed", { kind: "image" });
  await person.add("mixed", { kind: "chat" });
  const listening = (await person.ask("/v1/audio/speech", { input: "Good morning" })).body!.getReader();
  await listening.read();
  await listening.cancel();
  await Bun.sleep(50);
  await drainUsageWrites();
  expect((await db.select().from(schema.usageLogs).where(eq(schema.usageLogs.instanceId, person.instance.id))).map(row => [row.outcome, row.statusCode, row.costStatus]))
    .toEqual([["client_abort", 499, "unknown"]]);

  const entries = (await person.group()).entries as { id: string; rawModelId: string; kinds: string[] }[];
  const entry = (id: string) => entries.find(row => row.rawModelId === id)!;
  await person.own(`/api/groups/${person.groupId}/routing`, "PUT", { combos: [{ name: "Either", strategy: "failover", targets: [{ entryId: entry("mixed").id }, { entryId: entry("writer").id }] }] });
  expect(entry("mixed").kinds.toSorted()).toEqual(["chat", "image"]);
  const listed = (await (await person.ask("/v1/models")).json() as any).data as { id: string; kind: string }[];
  expect(listed.find(row => row.id === "Either")?.kind).toBe("chat");
  for (const id of ["mixed", "writer"]) {
    const said = await person.ask("/v1/chat/completions", { model: "Either", messages: [{ role: "user", content: "hi" }] });
    expect(said.status).toBe(200);
    expect(provider.calls.at(-1)!.json.model).toBe(id);
    // Without the first one the rule goes on with the other.
    await person.own(`/api/groups/${person.groupId}/entries/${entry("mixed").id}`, "PUT", { enabled: false });
  }
}, 60_000);

check("a connection that only chats here gives a group no other job", async () => {
  const provider = standInProvider({ writer: "chat", painter: "image" }, () => reply.clone());
  stops.push(provider.stop);
  const person = await relayPerson("jobs-chat", provider.origin);
  const kinds = async () => (await groupJobModels(person.owner, [person.groupId])).get(person.groupId)!.map(job => job.kind);
  expect(await kinds()).toEqual(["chat", "image"]);
  const saved = enginePool.connections.bind(enginePool);
  enginePool.connections = async owner => new Map([...await saved(owner)].map(([name, connection]) => [name, { ...connection, authMode: "oauth" }]));
  try { expect(await kinds()).toEqual(["chat"]); } finally { enginePool.connections = saved; }
}, 60_000);
