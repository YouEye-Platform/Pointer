import { afterAll, expect, spyOn, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { createStandaloneApp } from "../app";
import { db, schema } from "../db";
import { signJwt } from "../middleware/auth";
import { enginePool, initialEngineConfig } from "../services/engine";
import { drainUsageWrites } from "../services/usage-telemetry";
import { MEDIA_BODY_LIMITS } from "./media";

const enabled = process.env.POINTER_ENGINE_POSTGRES_TEST === "1";
if (enabled && !new URL(process.env.DATABASE_URL!).pathname.endsWith("/pointer_engine_test"))
  throw new Error("Engine PostgreSQL acceptance requires its disposable test database");
const check = enabled ? test : test.skip;
let upstream: ReturnType<typeof Bun.serve> | undefined;
afterAll(async () => { if (!enabled) return; await drainUsageWrites(); await enginePool.stop(); await upstream?.stop(true); });

check("media models: kinds listed, chat routes refuse them, a video job runs through its own route", async () => {
  const owner = `media-fixture-${Date.now()}`;
  await db.insert(schema.users).values({ id: owner, kind: "local", email: `${owner}@example.test`,
    name: "Media fixture", passwordHash: "fixture-not-used-for-login", role: "user" }).onConflictDoNothing();
  const token = await signJwt({ id: owner, email: `${owner}@example.test`, name: "Media fixture", role: "user" });
  const seen: string[] = [];
  const users: unknown[] = [];
  upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/v1/models") return Response.json({ data: [{ id: "chat-model", name: "Chat model" }] });
    const body = request.method === "POST" ? await request.json() as { model?: string; user?: unknown } : {};
    if ("user" in body) users.push(body.user);
    seen.push(`${request.method} ${path} ${body.model ?? ""}`.trim());
    if (request.method === "POST" && path === "/v1/videos")
      return Response.json({ id: "vid_fixture", object: "video", status: "queued", progress: 0, created_at: 1 });
    if (path === "/v1/videos/vid_fixture")
      return Response.json({ id: "vid_fixture", object: "video", status: "completed", progress: 100, created_at: 1 });
    if (path === "/v1/videos/vid_fixture/content") return new Response("fixture-video-bytes", { headers: { "content-type": "video/mp4" } });
    return Response.json({ id: "chatcmpl-fixture", object: "chat.completion", created: 1, model: "chat-model",
      choices: [{ index: 0, message: { role: "assistant", content: "fixture-chat" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 } });
  } });
  const app = createStandaloneApp();
  const call = (path: string, method = "GET", body?: object, credential = token) => app.request(path, {
    method, headers: { ...(path.startsWith("/v1beta/") ? { "x-goog-api-key": credential } : {}), authorization: `Bearer ${credential}`, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(path === "/api/connections/sync" ? { ...body, reference: false } : body) } : {}),
  });
  const json = async (response: Response, expected: number) => {
    const payload = await response.json() as any;
    if (response.status !== expected) throw new Error(`Expected ${expected}, received ${response.status}: ${JSON.stringify(payload)}`);
    return payload;
  };

  // A custom endpoint that serves chat and OpenAI video jobs. The engine keeps
  // media models out of discovery, so they are added as custom models.
  await json(await call("/api/connections/providers", "POST", { name: "studio", setDefault: true,
    provider: { adapter: "openai-chat", baseUrl: `http://127.0.0.1:${upstream.port}/v1`, apiKey: "fixture-studio-key",
      models: ["chat-model"], allowPrivateNetwork: true, videoApi: "openai" } }), 200);
  for (const modelId of ["studio-video-1", "gpt-image-1", "whisper-1", "gpt-4o-mini-tts"])
    await json(await call("/api/connections/custom-models", "POST", { provider: "studio", modelId }), 201);
  await json(await call("/api/connections/sync", "POST", {}), 200);
  const [account] = await db.select().from(schema.providerAccounts).where(and(eq(schema.providerAccounts.userId, owner), eq(schema.providerAccounts.engineProvider, "studio")));
  const models = await db.select().from(schema.providerModels).where(eq(schema.providerModels.providerId, account!.providerId));
  const byId = (id: string) => models.find(row => row.providerModelId === id)!;
  expect(Object.fromEntries(models.map(row => [row.providerModelId, (row.rawMetadata as { kind?: string }).kind])))
    .toEqual({ "chat-model": "chat", "studio-video-1": "video", "gpt-image-1": "image", "whisper-1": "speech", "gpt-4o-mini-tts": "tts" });

  // The video model comes first in the group: the role aliases still skip it.
  const group = await json(await call("/api/groups", "POST", { name: "Media group" }), 201);
  // Text to speech comes before the chat model: it is never a chat model and takes no alias either.
  for (const [id, alias] of [["studio-video-1", "Film maker"], ["gpt-image-1", "Painter"], ["gpt-4o-mini-tts", "Voice"], ["chat-model", "Writer"]] as const)
    await json(await call(`/api/groups/${group.id}/entries`, "POST", { catalogEntityId: byId(id).catalogEntityId,
      providerModelKey: byId(id).id, providerAccountId: account!.id, alias }), 201);
  const detail = await json(await call(`/api/groups/${group.id}`), 200);
  expect(detail.entries.map((entry: any) => [entry.alias, entry.kind, entry.hiddenAliases.includes("default")]))
    .toEqual([["Film maker", "video", false], ["Painter", "image", false], ["Voice", "tts", false], ["Writer", "chat", true]]);
  const [filmEntry, , voiceEntry, writerEntry] = detail.entries;
  expect((await json(await call(`/api/groups/${group.id}/routing`, "PUT", { combos: [{ name: "Mixed", strategy: "failover",
    targets: [{ entryId: writerEntry.id }, { entryId: filmEntry.id }] }] }), 400)).error).toContain("chat models only");
  expect((await json(await call(`/api/groups/${group.id}/routing`, "PUT", { combos: [{ name: "Films", strategy: "failover",
    targets: [{ entryId: filmEntry.id }] }] }), 400)).error).toContain("chat models only");
  expect((await json(await call(`/api/groups/${group.id}/routing`, "PUT", { combos: [{ name: "Voices", strategy: "failover",
    targets: [{ entryId: writerEntry.id }, { entryId: voiceEntry.id }] }] }), 400)).error).toContain("chat models only");
  const instance = await json(await call("/api/instances", "POST", { name: "Media app", modelGroupId: group.id }), 201);
  const other = await json(await call("/api/instances", "POST", { name: "Other app", modelGroupId: group.id }), 201);
  const key = (await json(await call("/api/keys", "POST", { instanceId: instance.id }), 201)).key as string;
  const otherKey = (await json(await call("/api/keys", "POST", { instanceId: other.id }), 201)).key as string;

  // Every /v1 request runs the key check once: each run adds 1 to the key's request count.
  const requestCount = async () => (await db.select({ count: schema.apiKeys.requestCount }).from(schema.apiKeys)
    .where(eq(schema.apiKeys.instanceId, instance.id)))[0]!.count ?? 0;
  const settledCount = async (expected: number) => {
    // The count is written after the response; wait for it, then make sure no further run lands.
    for (let tries = 0; tries < 50 && await requestCount() < expected; tries++) await Bun.sleep(20);
    await Bun.sleep(150);
    return requestCount();
  };
  let counted = await requestCount();
  for (const [path, method, body, status] of [
    ["/v1/models", "GET", undefined, 200],
    ["/v1/chat/completions", "POST", { model: "Writer", messages: [{ role: "user", content: "count" }] }, 200],
    ["/v1/videos", "POST", { model: "Writer", prompt: "count" }, 400],
  ] as const) {
    expect((await call(path, method, body, key)).status).toBe(status);
    expect(await settledCount(counted + 1)).toBe(counted + 1);
    counted += 1;
  }
  // Without a key the media routes still refuse before anything else.
  expect((await app.request("/v1/images/generations", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "Painter", prompt: "no key" }) })).status).toBe(401);

  const listed = await json(await call("/v1/models", "GET", undefined, key), 200);
  expect(Object.fromEntries(listed.data.map((row: any) => [row.id, row.kind])))
    .toEqual({ "Film maker": "video", "Painter": "image", "Voice": "tts", "Writer": "chat" });
  const gemini = await json(await call("/v1beta/models", "GET", undefined, key), 200);
  expect(gemini.models.find((row: any) => row.displayName === "Film maker").supportedGenerationMethods).toEqual([]);
  expect(gemini.models.find((row: any) => row.displayName === "Writer").supportedGenerationMethods).toContain("generateContent");
  const catalog = await json(await call(`/api/catalog?availability=all&pageSize=100&provider=${account!.providerId}&kind=video`), 200);
  expect(catalog.items.map((row: any) => row.kind)).toEqual(["video"]);

  // Chat routes take chat models only, and say which route serves a media model.
  const chat = await json(await call("/v1/chat/completions", "POST", { model: "default", messages: [{ role: "user", content: "hi" }] }, key), 200);
  expect(chat.choices[0].message.content).toBe("fixture-chat");
  const refused = await json(await call("/v1/chat/completions", "POST", { model: "Film maker", messages: [{ role: "user", content: "hi" }] }, key), 400);
  expect(refused.error).toMatchObject({ code: "model_kind_mismatch", message: "Film maker makes videos; use /v1/videos" });
  // Text to speech is listed but neither a chat route nor a media route serves it.
  expect((await json(await call("/v1/chat/completions", "POST", { model: "Voice", messages: [{ role: "user", content: "hi" }] }, key), 400)).error)
    .toMatchObject({ code: "model_kind_mismatch", message: "Voice makes speech from text, which no route here serves yet" });
  expect((await json(await call("/v1/responses", "POST", { model: "Painter", input: "hi" }, key), 400)).error.message)
    .toBe("Painter makes images; use /v1/images/generations");
  expect((await call("/v1beta/models/Film%20maker:generateContent", "POST", { contents: [{ role: "user", parts: [{ text: "hi" }] }] }, key)).status).toBe(400);

  // Media routes: the right kind, from the key's group, through a connection that can take it.
  const before = seen.length;
  expect((await json(await call("/v1/videos", "POST", { model: "Writer", prompt: "a lighthouse" }, key), 400)).error.message)
    .toBe("Writer is a chat model; use /v1/chat/completions or /v1/responses");
  expect((await json(await call("/v1/images/generations", "POST", { model: "Film maker", prompt: "a lighthouse" }, key), 400)).error.message)
    .toBe("Film maker is a video model; use /v1/videos");
  // Image jobs go only through a usable OpenAI API key, and this owner has none: a custom endpoint's image model is refused.
  expect((await json(await call("/v1/images/generations", "POST", { model: "Painter", prompt: "a lighthouse" }, key), 400)).error)
    .toMatchObject({ code: "media_connection_unsupported", message: "Image jobs need an OpenAI API key connection" });
  expect((await call("/v1/videos", "POST", { model: "studio/studio-video-1", prompt: "outside the group" }, key)).status).toBe(404);
  const form = new FormData();
  form.set("model", "whisper-1"); form.set("file", new Blob([new Uint8Array(16)], { type: "audio/wav" }), "a.wav");
  expect((await app.request("/v1/audio/transcriptions", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: form })).status).toBe(404);
  const oversized = await app.request("/v1/audio/transcriptions", { method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "multipart/form-data; boundary=x", "content-length": String(MEDIA_BODY_LIMITS.speech + 1) },
    body: new Uint8Array(MEDIA_BODY_LIMITS.speech + 1) });
  expect(oversized.status).toBe(413);
  expect(seen.length).toBe(before);

  const job = await json(await call("/v1/videos", "POST", { model: "Film maker", prompt: "a lighthouse at dusk", user: "alice" }, key), 200);
  expect(job.id).toMatch(/^video_ptr_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  expect(job.status).toBe("queued");
  expect(seen.at(-1)).toBe("POST /v1/videos studio-video-1");
  // The caller's user id reaches the provider scoped to this instance, as on chat routes.
  expect(users).toHaveLength(1);
  expect(users[0]).not.toBe("alice");
  expect(typeof users[0]).toBe("string");
  const read = await json(await call(`/v1/videos/${job.id}`, "GET", undefined, key), 200);
  expect(read).toMatchObject({ id: job.id, status: "completed", progress: 100 });
  const content = await call(`/v1/videos/${job.id}/content`, "GET", undefined, key);
  expect(content.status).toBe(200);
  expect(content.headers.get("content-type")).toBe("video/mp4");
  expect(await content.text()).toBe("fixture-video-bytes");
  // Another app of the same owner cannot read this app's job.
  expect((await call(`/v1/videos/${job.id}`, "GET", undefined, otherKey)).status).toBe(404);
  expect((await call("/v1/videos/video_ocx_forged", "GET", undefined, key)).status).toBe(404);

  await drainUsageWrites();
  const usage = await db.select().from(schema.usageLogs).where(eq(schema.usageLogs.instanceId, instance.id));
  expect(usage.map(row => [row.modelId, row.statusCode, row.outcome, row.providerAccountId]))
    .toContainEqual([byId("studio-video-1").modelId, 200, "success", account!.id]);
}, 120000);

check("image and transcription jobs go through the OpenAI API key: body relayed, user scoped, usage recorded", async () => {
  const owner = `media-openai-${Date.now()}`;
  await db.insert(schema.users).values({ id: owner, kind: "local", email: `${owner}@example.test`,
    name: "Media fixture", passwordHash: "fixture-not-used-for-login", role: "user" }).onConflictDoNothing();
  const token = await signJwt({ id: owner, email: `${owner}@example.test`, name: "Media fixture", role: "user" });
  const app = createStandaloneApp();
  const call = (path: string, method = "GET", body?: object, credential = token) => app.request(path, {
    method, headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(path === "/api/connections/sync" ? { ...body, reference: false } : body) } : {}),
  });
  const json = async (response: Response, expected: number) => {
    const payload = await response.json() as any;
    if (response.status !== expected) throw new Error(`Expected ${expected}, received ${response.status}: ${JSON.stringify(payload)}`);
    return payload;
  };
  // A stand-in for the OpenAI API that only lists models; the jobs themselves are answered below.
  const openai = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: request => new URL(request.url).pathname === "/v1/models"
    ? Response.json({ data: [{ id: "gpt-5.5" }] }) : new Response("not served", { status: 404 }) });

  try {
    // The engine's ChatGPT connection (`openai`) is there on every instance but is not offered and never usable:
    // a custom model on it is refused, and it gets no account models.
    expect((await call("/api/connections/custom-models", "POST", { provider: "openai", modelId: "gpt-image-1" })).status).toBe(403);
    await json(await call("/api/connections/sync", "POST", {}), 200);
    const signIn = await db.select({ id: schema.providerAccountModels.id }).from(schema.providerAccountModels)
      .innerJoin(schema.providerAccounts, eq(schema.providerAccounts.id, schema.providerAccountModels.providerAccountId))
      .where(and(eq(schema.providerAccounts.userId, owner), eq(schema.providerAccounts.engineProvider, "openai")));
    expect(signIn).toEqual([]);

    // An OpenAI API key: image and transcription models are added to it as custom models.
    await json(await call("/api/connections/providers", "POST", { name: "openai-apikey",
      provider: { adapter: "openai-responses", baseUrl: `http://127.0.0.1:${openai.port}/v1`, apiKey: "fixture-openai-key", allowPrivateNetwork: true } }), 200);
    for (const modelId of ["gpt-image-1", "whisper-1"])
      await json(await call("/api/connections/custom-models", "POST", { provider: "openai-apikey", modelId }), 201);
    await json(await call("/api/connections/sync", "POST", {}), 200);
    // The sync made the key the engine's default and turned ChatGPT off, so the engine sends these jobs through the key.
    // (Pointer's own list leaves ChatGPT out, so this asks the engine itself.)
    const rows = await (await enginePool.run(owner, initialEngineConfig, engine => engine.management("/api/providers")))
      .json() as { name: string; disabled?: boolean }[];
    expect(rows.find(row => row.name === "openai")?.disabled).toBe(true);
    expect((await json(await call("/api/connections/providers"), 200) as { name: string }[]).map(row => row.name)).toContain("openai-apikey");
  } finally {
    await openai.stop(true);
  }
  const [account] = await db.select().from(schema.providerAccounts).where(and(eq(schema.providerAccounts.userId, owner), eq(schema.providerAccounts.engineProvider, "openai-apikey")));
  const models = await db.select().from(schema.providerModels).where(eq(schema.providerModels.providerId, account!.providerId));
  const byId = (id: string) => models.find(row => row.providerModelId === id)!;
  expect([byId("gpt-image-1"), byId("whisper-1")].map(row => (row.rawMetadata as { kind?: string }).kind)).toEqual(["image", "speech"]);
  const group = await json(await call("/api/groups", "POST", { name: "Key media" }), 201);
  for (const [id, alias] of [["gpt-image-1", "Painter"], ["whisper-1", "Listener"]] as const)
    await json(await call(`/api/groups/${group.id}/entries`, "POST", { catalogEntityId: byId(id).catalogEntityId,
      providerModelKey: byId(id).id, providerAccountId: account!.id, alias }), 201);
  const instance = await json(await call("/api/instances", "POST", { name: "Key media app", modelGroupId: group.id }), 201);
  const key = (await json(await call("/api/keys", "POST", { instanceId: instance.id }), 201)).key as string;

  // The key is a stand-in, so the engine call itself is one too: it keeps what Pointer sends and answers as the
  // provider would.
  const sent: { path: string; body: unknown; contentType: string | null }[] = [];
  const run = spyOn(enginePool, "run").mockImplementation(async (_owner, _config, action) => action({
    inference: async (path: string, init: RequestInit = {}) => {
      const request = new Request("http://engine.test", { method: init.method, headers: init.headers, body: init.body });
      const type = request.headers.get("content-type");
      sent.push({ path, contentType: type, body: type?.startsWith("multipart/form-data") ? await request.formData() : await request.json() });
      return path === "/v1/images/generations"
        ? Response.json({ created: 1, data: [{ b64_json: "aW1hZ2U=" }], usage: { input_tokens: 7, output_tokens: 11, total_tokens: 18 } })
        : Response.json({ text: "hello", usage: { type: "tokens", input_tokens: 5, output_tokens: 1, total_tokens: 6 } });
    },
  } as never));
  try {
    const image = await json(await call("/v1/images/generations", "POST", { model: "Painter", prompt: "a lighthouse", user: "alice" }, key), 200);
    expect(image.data[0].b64_json).toBe("aW1hZ2U=");
    expect(sent[0]!.path).toBe("/v1/images/generations");
    const imageBody = sent[0]!.body as { model: string; prompt: string; user: string };
    // The bare model of the connection the engine uses; the caller's user scoped to the instance.
    expect(imageBody).toMatchObject({ model: "gpt-image-1", prompt: "a lighthouse" });
    expect(typeof imageBody.user).toBe("string");
    expect(imageBody.user).not.toBe("alice");

    const audio = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);
    const form = new FormData();
    form.set("model", "Listener"); form.set("user", "alice"); form.set("language", "en");
    form.set("file", new Blob([audio], { type: "audio/wav" }), "clip.wav");
    const transcription = await app.request("/v1/audio/transcriptions", { method: "POST", headers: { authorization: `Bearer ${key}` }, body: form });
    expect(await json(transcription, 200)).toMatchObject({ text: "hello" });
    expect(sent[1]!.path).toBe("/v1/audio/transcriptions");
    expect(sent[1]!.contentType).toStartWith("multipart/form-data; boundary=");
    const relayed = sent[1]!.body as FormData;
    // The form is rebuilt: model replaced, every other field and the file kept, user scoped.
    expect(relayed.get("model")).toBe("whisper-1");
    expect(relayed.get("language")).toBe("en");
    expect(relayed.get("user")).toBe(imageBody.user);
    const file = relayed.get("file") as File;
    expect(file.name).toBe("clip.wav");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(audio);
  } finally {
    run.mockRestore();
  }

  await drainUsageWrites();
  const usage = await db.select().from(schema.usageLogs).where(eq(schema.usageLogs.instanceId, instance.id));
  expect(usage.map(row => [row.modelId, row.statusCode, row.outcome, row.providerAccountId, row.inputTokens, row.outputTokens]).sort())
    .toEqual([[byId("gpt-image-1").modelId, 200, "success", account!.id, 7, 11], [byId("whisper-1").modelId, 200, "success", account!.id, 5, 1]].sort());
}, 120000);
