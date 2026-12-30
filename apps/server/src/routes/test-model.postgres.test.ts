import { afterAll, expect, spyOn, test } from "bun:test";
import { eq, like } from "drizzle-orm";
import { createStandaloneApp } from "../app";
import { db, schema } from "../db";
import { signJwt } from "../middleware/auth";
import * as endpoint from "../services/endpoint-fetch";
import { enginePool } from "../services/engine";
import { answerPatience, removeInterruptedTests } from "../services/model-tests";
import * as vendors from "../services/provider-vendor";
import { drainUsageWrites } from "../services/usage-telemetry";
import { relayPerson, standInProvider } from "./relay-test-fixture";

const check = process.env.POINTER_ENGINE_POSTGRES_TEST === "1" ? test : test.skip;
const stops: (() => unknown)[] = [];
afterAll(async () => { await drainUsageWrites(); await enginePool.stop(); for (const stop of stops) await stop(); });

const PNG = "iVBORw0KGgo=";
const leftTests = async (owner: string) => (await db.select().from(schema.instances).where(eq(schema.instances.userId, owner))).filter(row => row.id.startsWith("test_")).length;

check("a model of every type is tried as an app would ask it, and nothing of the test stays", async () => {
  let film = "queued", ears: "json" | "text" = "json", refuse = false, linked = "";
  const provider = standInProvider({ writer: "chat", painter: "image", voice: "tts", ears: "speech", vectors: "embedding", sorter: "rerank", judge: "decision", film: "video" }, call => {
    if (refuse) return Response.json({ error: { message: "secret detail" } }, { status: 402 });
    if (call.path === "/v1/images/generations") return Response.json({ created: 1, data: [linked ? { url: linked } : { b64_json: PNG }] });
    if (call.path === "/v1/audio/speech") return new Response("sound", { headers: { "content-type": "audio/mpeg" } });
    if (call.path === "/v1/audio/transcriptions") return ears === "json" ? Response.json({ text: "hello there" }) : new Response("hello there", { headers: { "content-type": "text/plain" } });
    if (call.path === "/v1/embeddings") return Response.json({ data: [[1, 0], [0, 1], [2, 0.2]].map((embedding, index) => ({ index, embedding })).reverse(), usage: { prompt_tokens: 3 } });
    if (call.path === "/v1/rerank") return Response.json({ results: [{ index: 0, relevance_score: 0.1 }, { index: 1, relevance_score: 0.9 }] });
    if (call.path === "/v1/decisions") return Response.json({ answers: [{ type: "predicate", name: "answer", probability: 0.97 }] });
    if (call.method === "POST" && call.path === "/v1/videos") return Response.json({ id: "job-1", status: "queued" });
    if (call.path === "/v1/videos/job-1") return Response.json({ id: "job-1", status: film, progress: 40 });
    if (call.path === "/v1/videos/job-1/content") return new Response("moving", { headers: { "content-type": "video/mp4" } });
  });
  stops.push(provider.stop);
  const person = await relayPerson("tester", provider.origin, { group: [] });
  const stranger = await relayPerson("stranger", provider.origin, { group: [] });
  const tokenOf = (id: string) => signJwt({ id, email: `${id}@example.test`, name: "Relay fixture", role: "user" });
  const app = createStandaloneApp();
  const route = (modelId: string) => ({ providerId: person.account.providerId, providerAccountId: person.account.id, modelId });
  const send = async (path: string, body?: object, owner = person.owner) => app.request(`/api/test-model${path}`, { method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${await tokenOf(owner)}`, ...(body && !(body instanceof FormData) ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}) });
  const answer = async (response: Response) => ({ status: response.status, body: await response.json() as any });

  const { models } = await person.own("/api/test-model/targets");
  const kinds = Object.fromEntries(models.flatMap((model: any) => model.providers.map((target: any) => [target.rawModelId, target.kinds])));
  expect(kinds).toEqual({ writer: ["chat"], painter: ["image"], voice: ["tts"], ears: ["speech"], vectors: ["embedding"], sorter: ["rerank"], judge: ["decision"], film: ["video"] });

  expect(await answer(await send("", { ...route("painter"), kind: "image", prompt: "a lighthouse" }))).toEqual({ status: 200, body: { pictures: [PNG] } });
  expect(provider.calls.at(-1)!.json).toMatchObject({ model: "painter", prompt: "a lighthouse" });

  // A provider that answers with a link to the internet: the page gets the picture itself, or hears that there is none.
  linked = "https://files.example.test/a.png";
  const original = endpoint.pinnedFetch, fetching = spyOn(endpoint, "pinnedFetch");
  try {
    const asked: [string, boolean, string | null][] = [];
    let gone = false;
    fetching.mockImplementation(async (url, init, local) => {
      if (!String(url).startsWith("https://files.example.test/")) return original(url, init, local);
      asked.push([String(url), local, new Headers(init.headers).get("authorization")]);
      return gone ? new Response("", { status: 404 }) : new Response(Buffer.from(PNG, "base64"));
    });
    expect(await answer(await send("", { ...route("painter"), kind: "image", prompt: "a lighthouse" }))).toEqual({ status: 200, body: { pictures: [PNG] } });
    expect(asked).toEqual([[linked, false, null]]);
    gone = true;
    expect((await answer(await send("", { ...route("painter"), kind: "image", prompt: "a lighthouse" }))).status).toBe(502);
  } finally { fetching.mockRestore(); linked = ""; }

  const spoken = await send("", { ...route("voice"), kind: "tts", text: "Good evening", voice: "nova" });
  expect([spoken.headers.get("content-type"), await spoken.text()]).toEqual(["audio/mpeg", "sound"]);
  expect(provider.calls.at(-1)!.json).toMatchObject({ input: "Good evening", voice: "nova" });

  for (const form of ["json", "text"] as const) {
    ears = form;
    const clip = new FormData();
    for (const [name, value] of Object.entries(route("ears"))) clip.set(name, value);
    clip.set("file", new File(["clip"], "clip.wav", { type: "audio/wav" }));
    expect(await answer(await send("", clip))).toEqual({ status: 200, body: { text: "hello there" } });
  }
  expect([provider.calls.at(-1)!.form!.get("model"), (provider.calls.at(-1)!.form!.get("file") as File).name]).toEqual(["ears", "clip.wav"]);

  const near = await answer(await send("", { ...route("vectors"), kind: "embedding", query: "cat", texts: ["bus", "kitten"] }));
  expect(near.body).toMatchObject({ dimensions: 2, results: [{ index: 1 }, { index: 0, score: 0 }] });
  expect(near.body.results[0].score).toBeCloseTo(0.995, 2);
  expect((await answer(await send("", { ...route("sorter"), kind: "rerank", query: "cat", texts: ["bus", "kitten"] }))).body)
    .toEqual({ results: [{ index: 1, score: 0.9 }, { index: 0, score: 0.1 }] });
  expect((await answer(await send("", { ...route("judge"), kind: "decision", text: "It broke", question: "Is this a complaint?" }))).body).toEqual({ probability: 0.97 });

  // A video's test lasts as long as the video: followed by its person only, and gone once its file was read.
  const started = (await answer(await send("", { ...route("film"), kind: "video", prompt: "waves" }))).body;
  expect(started).toMatchObject({ status: "waiting" });
  expect((await person.own("/api/instances")).map((row: any) => row.name)).toEqual(["Notes"]);
  expect((await person.own("/api/keys")).length).toBe(1);
  expect((await send(`/videos/${started.id}`, undefined, stranger.owner)).status).toBe(404);
  film = "in_progress";
  expect((await answer(await send(`/videos/${started.id}`))).body).toEqual({ id: started.id, status: "working", progress: 40 });
  film = "completed";
  expect((await answer(await send(`/videos/${started.id}`))).body).toMatchObject({ status: "completed" });
  const file = await send(`/videos/${started.id}/content`);
  expect([file.headers.get("content-type"), await file.text()]).toEqual(["video/mp4", "moving"]);
  expect((await send(`/videos/${started.id}`)).status).toBe(404);

  // Refusals: of the request, of the wrong type, and of the provider without what it wrote.
  expect((await send("", { ...route("sorter"), kind: "rerank", query: "cat", texts: ["one"] })).status).toBe(400);
  expect((await answer(await send("", { ...route("writer"), kind: "image", prompt: "a lighthouse" }))).status).toBe(502);
  expect((await send("", { ...route("writer"), kind: "image", prompt: "x", providerAccountId: stranger.account.id })).status).toBe(400);
  refuse = true;
  const refused = await answer(await send("", { ...route("painter"), kind: "image", prompt: "a lighthouse" }));
  expect(refused).toMatchObject({ status: 502, body: { upstreamStatus: 402 } });
  expect(JSON.stringify(refused)).not.toContain("secret detail");

  await Bun.sleep(50);
  await drainUsageWrites();
  expect(await leftTests(person.owner)).toBe(0);
  const used = await db.select().from(schema.usageLogs).where(eq(schema.usageLogs.userId, person.owner));
  expect(new Set(used.map(row => row.source))).toEqual(new Set(["test"]));
}, 90_000);

check("an answer that takes minutes is waited for over several requests, by its person only, and ends when nobody waits", async () => {
  let paint = Promise.withResolvers<Response>(), asked = 0;
  const provider = standInProvider({ painter: "image" }, () => { asked++; return paint.promise; });
  stops.push(provider.stop);
  const person = await relayPerson("patient", provider.origin, { group: [] });
  const stranger = await relayPerson("impatient", provider.origin, { group: [] });
  const app = createStandaloneApp();
  const send = async (path: string, body?: object, owner = person.owner, signal?: AbortSignal) => app.request(`/api/test-model${path}`, { method: body ? "POST" : "GET", signal,
    headers: { authorization: `Bearer ${await signJwt({ id: owner, email: `${owner}@example.test`, name: "Relay fixture", role: "user" })}`, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  const question = { providerId: person.account.providerId, providerAccountId: person.account.id, modelId: "painter", kind: "image", prompt: "a lighthouse" };
  const usual = answerPatience.ms;
  answerPatience.ms = 30;
  try {
    const first = await send("", question);
    expect(first.status).toBe(202);
    const { later } = await first.json() as { later: string };
    expect((await send(`/answers/${later}`, undefined, stranger.owner)).status).toBe(404);
    expect((await send(`/answers/${later}`)).status).toBe(202);
    expect(await leftTests(person.owner)).toBe(1);
    answerPatience.ms = 20_000;
    const waiting = send(`/answers/${later}`);
    paint.resolve(Response.json({ created: 1, data: [{ b64_json: PNG }] }));
    const answer = await waiting;
    expect([answer.status, await answer.json()]).toEqual([200, { pictures: [PNG] }] as any);
    expect((await send(`/answers/${later}`)).status).toBe(404);

    // A page that goes away ends the work, and the test's app with it.
    paint = Promise.withResolvers();
    const page = new AbortController(), left = send("", question, person.owner, page.signal);
    while (asked < 2) await Bun.sleep(5);
    page.abort();
    await Promise.resolve(left).catch(() => {});
    for (let tries = 0; await leftTests(person.owner) && tries < 100; tries++) await Bun.sleep(20);
    expect(await leftTests(person.owner)).toBe(0);
  } finally { answerPatience.ms = usual; paint.resolve(Response.json({ data: [] })); }
}, 60_000);

check("only what a connection can be used for is offered, and a restart clears what a test left", async () => {
  const provider = standInProvider({ writer: "chat", painter: "image" }, () => undefined);
  stops.push(provider.stop);
  const person = await relayPerson("limits", provider.origin, { group: [] });
  const served = spyOn(vendors, "servedKinds").mockReturnValue(["chat"]);
  try {
    const { models } = await person.own("/api/test-model/targets");
    expect(models.flatMap((model: any) => model.providers.map((target: any) => [target.rawModelId, target.kinds])).sort()).toEqual([["painter", []], ["writer", ["chat"]]]);
  } finally { served.mockRestore(); }
  await db.insert(schema.instances).values({ id: `test_${person.owner}`, userId: person.owner, name: "Temporary model test" });
  await removeInterruptedTests();
  expect((await db.select().from(schema.instances).where(like(schema.instances.id, "test\\_%"))).length).toBe(0);
  expect((await person.own("/api/instances")).length).toBe(1);
}, 60_000);
