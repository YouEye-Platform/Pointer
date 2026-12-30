import { afterAll, expect, spyOn, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db";
import * as files from "../services/endpoint-fetch";
import { enginePool } from "../services/engine";
import * as vendors from "../services/provider-vendor";
import { drainUsageWrites } from "../services/usage-telemetry";
import { failInterruptedVideoJobs, INTERRUPTED } from "../services/video-jobs";
import { relayPerson, standInProvider } from "./relay-test-fixture";

const check = process.env.POINTER_ENGINE_POSTGRES_TEST === "1" ? test : test.skip;
const stops: (() => unknown)[] = [];
afterAll(async () => { await drainUsageWrites(); await enginePool.stop(); for (const stop of stops) await stop(); });

const KEY = "fixture-video-key";
type Person = Awaited<ReturnType<typeof relayPerson>>;
const asking = (person: Person) => async (path: string, body?: object) => {
  const answer = await person.ask(path, body);
  return { status: answer.status, body: await answer.json() as any };
};
const outcomes = async (person: Person) => { await drainUsageWrites();
  return (await db.select().from(schema.usageLogs).where(eq(schema.usageLogs.instanceId, person.instance.id))).map(row => [row.statusCode, row.outcome]); };
const amounts = async (person: Person) => (await db.select().from(schema.usageLogs).where(and(eq(schema.usageLogs.instanceId, person.instance.id), eq(schema.usageLogs.outcome, "success"))))
  .map(row => [row.kind, row.unit, row.quantity, row.costStatus, row.costUsd]);

check("OpenRouter: both styles start a job, its file comes with the key from its own address only", async () => {
  let state: Record<string, unknown> = { status: "in_progress" };
  // Another host, which hands out finished files and must never see the key.
  const elsewhere = standInProvider({}, () => new Response("far-away-video", { headers: { "content-type": "video/mp4" } }));
  const provider = standInProvider({ writer: "chat", film: "video" }, call => {
    if (call.method === "POST" && call.path === "/v1/videos") return Response.json({ id: "job/1", status: "pending", polling_url: "/api/v1/videos/job" }, { status: 202 });
    if (call.path === "/v1/videos/job%2F1") return Response.json({ id: "job/1", ...state });
    if (call.path === "/v1/videos/job%2F1/content") return call.headers.get("range")
      ? new Response("vid", { status: 206, headers: { "content-type": "video/mp4", "content-range": "bytes 0-2/9" } })
      : new Response(`video-${call.search}`, { headers: { "content-type": "video/mp4", "accept-ranges": "bytes" } });
  });
  stops.push(provider.stop, elsewhere.stop);
  const person = await relayPerson("films", provider.origin, { group: ["writer", "film"], key: KEY });
  const ask = asking(person);
  const run = spyOn(enginePool, "run");
  const vendor = spyOn(vendors, "connectionVendor").mockReturnValue("openrouter");
  const pinned = files.pinnedFetch;
  // The far host is this machine here; what is asked of it is what counts.
  const fetched: { url: string; headers: Headers; local: boolean }[] = [];
  const fetching = spyOn(files, "pinnedFetch").mockImplementation((url, init, local) => {
    fetched.push({ url: String(url), headers: new Headers(init.headers), local });
    return pinned(String(url).replace("https://files.example.test", elsewhere.origin), init, true);
  });
  try {
    const first = await ask("/v1/videos", { model: "default", prompt: "a lighthouse", duration: 5, resolution: "720p" });
    expect(first).toMatchObject({ status: 202, body: { status: "pending", model: "Film" } });
    expect(provider.calls.at(-1)).toMatchObject({ path: "/v1/videos", json: { model: "film", prompt: "a lighthouse", duration: 5, resolution: "720p" } });
    const { id } = first.body;
    expect(id).toStartWith("video_ptr_");
    expect(first.body.polling_url).toBe(`http://localhost/v1/videos/${id}`);
    const second = await ask("/v1/videos", { model: "film", prompt: "a lighthouse", seconds: "4", size: "1280x720" });
    expect(second).toMatchObject({ status: 200, body: { object: "video", status: "queued", error: null } });
    expect(provider.calls.at(-1)!.json).toEqual({ model: "film", prompt: "a lighthouse", duration: 4, size: "1280x720" });

    // Going on from an earlier video: the provider gets its own name of it, a stranger's id is refused.
    expect((await ask("/v1/videos", { model: "film", prompt: "more", previous_job_id: id })).status).toBe(202);
    expect(provider.calls.at(-1)!.json.previous_job_id).toBe("job/1");
    const count = provider.calls.length;
    expect((await ask("/v1/videos", { model: "film", prompt: "more", previous_job_id: "job/1" })).status).toBe(400);
    expect((await ask("/v1/videos", { model: "writer", prompt: "x" })).body.error.code).toBe("model_kind_mismatch");
    expect((await ask("/v1/videos", { model: "film" })).status).toBe(400);
    expect(provider.calls).toHaveLength(count);

    expect((await ask(`/v1/videos/${id}`)).body).toMatchObject({ id, status: "in_progress" });
    expect((await ask(`/v1/videos/${id}/content`)).body.error.code).toBe("video_not_ready");

    state = { status: "completed", unsigned_urls: [`${provider.origin}/v1/videos/job%2F1/content?index=0`, "/v1/videos/job%2F1/content?index=1", "https://files.example.test/third.mp4"], usage: { cost: 0.4 } };
    const done = (await ask(`/v1/videos/${id}`)).body;
    expect(done).toMatchObject({ status: "completed", usage: { cost: 0.4 } });
    expect(done.unsigned_urls).toHaveLength(3);
    const file = async (index: number) => (await person.ask(`/v1/videos/${id}/content?index=${index}`)).text();
    expect([await file(0), await file(1)]).toEqual(["video-?index=0", "video-?index=1"]);
    expect(provider.calls.at(-1)!.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(await file(2)).toBe("far-away-video");
    expect(elsewhere.calls.at(-1)!.headers.get("authorization")).toBeNull();
    // Outside the provider's own address the owner's network is out of reach too.
    expect(fetched.at(-1)).toMatchObject({ url: "https://files.example.test/third.mp4", local: false });
    expect((await person.ask(`/v1/videos/${id}/content?index=3`)).status).toBe(404);
    const part = await person.app(`/v1/videos/${id}/content`, { range: "bytes=0-2" });
    expect([part.status, part.headers.get("content-range"), await part.text()]).toEqual([206, "bytes 0-2/9", "vid"]);
    // No addresses at all: the file is at the job's own.
    state = { status: "completed" };
    expect(await file(0)).toBe("video-?index=0");

    await drainUsageWrites();
    expect((await amounts(person)).map(([, , quantity]) => quantity).sort()).toEqual(["4", "5", null]);
    state = { status: "failed", error: "The prompt was refused" };
    expect((await ask(`/v1/videos/${id}`)).body).toMatchObject({ status: "failed", error: "The prompt was refused" });
    expect((await ask(`/v1/videos/${second.body.id}`)).body.error).toEqual({ code: "video_failed", message: "The prompt was refused" });
    expect((await ask(`/v1/videos/${id}/content`)).body.error).toMatchObject({ code: "video_failed", message: "The prompt was refused" });

    // Another app of the same person does not know the job.
    const other = await person.own("/api/instances", "POST", { name: "Other", modelGroupId: person.groupId });
    const otherKey = (await person.own("/api/keys", "POST", { instanceId: other.id })).key as string;
    expect((await person.app(`/v1/videos/${id}`, {}, otherKey)).status).toBe(404);
    expect(run).not.toHaveBeenCalled();
    expect(await outcomes(person)).toEqual([[202, "success"], [202, "success"], [202, "success"]]);
    // The cost came with the finished job. What failed made nothing, whatever was asked for; how long the third is, nobody said.
    expect((await amounts(person)).sort()).toEqual([["video", "seconds", "0", "unknown", null], ["video", "seconds", "0", "known", "0.4"], ["video", "seconds", null, "unknown", null]].sort());
  } finally { fetching.mockRestore(); vendor.mockRestore(); run.mockRestore(); }
}, 60_000);

check("xAI: a model of the Video list makes a job there, whose file is fetched without the key", async () => {
  let state: Record<string, unknown> = { status: "pending", progress: 30 };
  const elsewhere = standInProvider({}, call => call.headers.get("range")
    ? new Response("far", { status: 206, headers: { "content-type": "video/mp4", "content-range": "bytes 0-2/14" } }) : new Response("far-away-video", { headers: { "content-type": "video/mp4" } }));
  const provider = standInProvider({ "grok-writer": "chat", "grok-imagine-video": "video" }, call => {
    if (call.method === "POST" && call.path === "/v1/videos/generations") return Response.json({ request_id: "job/1" });
    if (call.path === "/v1/videos/job%2F1") return Response.json(state, { status: state.status === "pending" ? 202 : 200 });
  });
  stops.push(provider.stop, elsewhere.stop);
  const person = await relayPerson("grokfilms", provider.origin, { group: ["grok-writer"], key: KEY });
  await person.add("grok-imagine-video");
  const ask = asking(person);
  const run = spyOn(enginePool, "run");
  const vendor = spyOn(vendors, "connectionVendor").mockReturnValue("xai");
  const pinned = files.pinnedFetch;
  const fetched: { url: string; local: boolean }[] = [];
  const fetching = spyOn(files, "pinnedFetch").mockImplementation((url, init, local) => {
    fetched.push({ url: String(url), local });
    return pinned(String(url).replace("https://files.example.test", elsewhere.origin), init, true);
  });
  try {
    const first = await ask("/v1/videos", { model: "default", prompt: "a lighthouse", seconds: "4", size: "1280x720", user: "alice" });
    expect(first).toMatchObject({ status: 200, body: { object: "video", status: "queued", error: null } });
    const sent = provider.calls.at(-1)!;
    expect(sent).toMatchObject({ path: "/v1/videos/generations", json: { model: "grok-imagine-video", prompt: "a lighthouse", duration: 4, resolution: "720p", aspect_ratio: "16:9" } });
    expect(sent.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(sent.json.user).not.toBe("alice");
    const { id } = first.body;
    const second = await ask("/v1/videos", { model: "grok-imagine-video", prompt: "a harbour", duration: 5 });
    expect(second).toMatchObject({ status: 202, body: { status: "pending" } });
    expect((await ask("/v1/videos", { model: "grok-imagine-video", prompt: "more", previous_job_id: id })).status).toBe(400);

    expect((await ask(`/v1/videos/${id}`)).body).toMatchObject({ id, status: "queued", progress: 30 });
    expect((await ask(`/v1/videos/${id}/content`)).body.error.code).toBe("video_not_ready");
    state = { status: "done", progress: 100, model: "grok-imagine-video", video: { url: "https://files.example.test/one.mp4", duration: 4, respect_moderation: true }, usage: { cost_in_usd_ticks: 2_000_000_000 } };
    const done = (await ask(`/v1/videos/${id}`)).body;
    expect(done).toMatchObject({ status: "completed", seconds: "4", unsigned_urls: [`http://localhost/v1/videos/${id}/content`] });
    expect(JSON.stringify(done)).not.toContain("files.example.test");
    expect(await (await person.ask(`/v1/videos/${id}/content`)).text()).toBe("far-away-video");
    expect(elsewhere.calls.at(-1)!.headers.get("authorization")).toBeNull();
    expect(fetched.at(-1)).toMatchObject({ url: "https://files.example.test/one.mp4", local: false });
    expect((await person.app(`/v1/videos/${id}/content`, { range: "bytes=0-2" })).status).toBe(206);
    expect((await person.ask(`/v1/videos/${id}/content?variant=thumbnail`)).status).toBe(404);

    // A finished video that xAI withholds made nothing; it may still have cost.
    state = { ...state, video: { url: "", duration: 5, respect_moderation: false } };
    expect((await ask(`/v1/videos/${second.body.id}`)).body.status).toBe("failed");
    expect((await ask(`/v1/videos/${second.body.id}/content`)).body.error.code).toBe("video_failed");
    expect(run).not.toHaveBeenCalled();
    expect(await outcomes(person)).toEqual([[200, "success"], [200, "success"]]);
    expect((await amounts(person)).map(([, , quantity, status, cost]) => [quantity, status, cost]).sort()).toEqual([["0", "known", "0.2"], ["4", "known", "0.2"]]);
  } finally { fetching.mockRestore(); vendor.mockRestore(); run.mockRestore(); }
}, 60_000);

check("a server without jobs: the job is kept here, one at a time, and says so when a restart cut it off", async () => {
  const waiting: ((answer: Response) => void)[] = [];
  let refuse: Response | undefined;
  let form = false;
  const provider = standInProvider({ writer: "chat", film: "video" }, call => {
    if (call.method === "POST" && call.path === "/video") return refuse ?? new Promise<Response>(resolve => waiting.push(resolve));
    if (call.path === "/generated-videos/one.mp4") return new Response("local-video", { headers: { "content-type": "video/mp4" } });
    if (form && call.path === "/v1/videos") return Response.json({ id: "own-1", status: "queued" });
    if (form && call.path === "/v1/videos/own-1/content") return new Response(`own${call.search}`, { headers: { "content-type": "image/webp" } });
  });
  stops.push(provider.stop);
  const person = await relayPerson("homefilms", provider.origin, { group: ["writer", "film"], key: KEY });
  const ask = asking(person);
  const made = () => provider.calls.filter(call => call.path === "/video");
  const until = async (ready: () => unknown | Promise<unknown>) => { for (let tries = 0; tries < 200; tries++) { if (await ready()) return; await Bun.sleep(25); } throw new Error("Nothing happened"); };
  const status = async (id: string) => (await ask(`/v1/videos/${id}`)).body;

  // Refused at once: the caller hears it, and no job is left.
  refuse = Response.json({ error: { message: 'model "film" not found' } }, { status: 404 });
  expect((await ask("/v1/videos", { model: "film", prompt: "x" })).body.error.message).toContain('model "film" not found');
  expect(await db.select().from(schema.videoJobs).where(eq(schema.videoJobs.instanceId, person.instance.id))).toEqual([]);
  refuse = undefined;
  expect((await ask("/v1/videos", { model: "film", prompt: "x", input_references: [{ type: "video_url", video_url: { url: "https://files.example.test/a.mp4" } }] })).status).toBe(400);

  const [one, two] = await Promise.all([ask("/v1/videos", { prompt: "a lighthouse", seconds: 4, user: "alice" }), ask("/v1/videos", { model: "film", prompt: "a harbour", duration: 5 })]);
  expect([one.status, two.status]).toEqual([200, 202]);
  expect(one.body).toMatchObject({ model: "Film", seconds: "4" });
  // One after the other: the second waits for the first.
  expect(waiting).toHaveLength(1);
  const sent = made().at(-1)!.json;
  const [now, next] = sent.prompt === "a lighthouse" ? [one.body.id, two.body.id] : [two.body.id, one.body.id];
  expect((await status(now)).status).toBe("in_progress");
  expect(["queued", "pending"]).toContain((await status(next)).status);
  waiting.shift()!(Response.json({ created: 1, data: [{ url: `${provider.origin}/generated-videos/one.mp4` }] }));
  await until(async () => (await status(now)).status === "completed");
  await until(() => waiting.length);
  expect(made().find(call => call.json.prompt === "a lighthouse")!.json.user).not.toBe("alice");
  const [kept] = await db.select().from(schema.videoJobs).where(and(eq(schema.videoJobs.instanceId, person.instance.id), eq(schema.videoJobs.state, "completed")));
  // The path, never the server's address of that day.
  expect(kept!.file).toBe("/generated-videos/one.mp4");
  expect(await (await person.ask(`/v1/videos/${now}/content`)).text()).toBe("local-video");
  expect((await person.ask(`/v1/videos/${now}/content?variant=thumbnail`)).status).toBe(404);
  // A failure while it is made is the job's.
  waiting.shift()!(Response.json({ error: { message: "out of memory" } }, { status: 500 }));
  await until(async () => (await status(next)).status === "failed");
  expect(JSON.stringify((await status(next)).error)).toContain("out of memory");
  // What the provider wrote about the connection's key stays here.
  const later = (await ask("/v1/videos", { model: "film", prompt: "x" })).body.id as string;
  await until(() => waiting.length);
  waiting.shift()!(Response.json({ error: { message: "Incorrect API key provided: xa***" } }, { status: 400 }));
  await until(async () => (await status(later)).status === "failed");
  expect((await status(later)).error.message).toBe("The provider refused the key of this connection");

  // A few may wait, no more.
  const queue = await Promise.all([1, 2, 3, 4].map(n => ask("/v1/videos", { model: "film", prompt: `film ${n}` })));
  expect(queue.map(answer => answer.status)).toEqual([200, 200, 200, 200]);
  expect((await ask("/v1/videos", { model: "film", prompt: "film 5" })).body.error.code).toBe("too_many_videos");
  for (let n = 0; n < 4; n++) { await until(() => waiting.length); waiting.shift()!(Response.json({ data: [{ url: "/generated-videos/one.mp4" }] })); }
  await until(async () => (await status(queue[3]!.body.id)).status === "completed");

  // After a restart: a finished job reads as before, one that was being made says why it is not.
  const cut = queue[0]!.body.id as string;
  const rows = await db.select().from(schema.videoJobs).where(eq(schema.videoJobs.instanceId, person.instance.id));
  await db.update(schema.videoJobs).set({ state: "in_progress", file: null }).where(eq(schema.videoJobs.id, rows.find(row => row.model === "film" && row.state === "completed" && row.id !== kept!.id)!.id));
  const states = async () => Promise.all(queue.map(async answer => status(answer.body.id)));
  expect((await states()).filter(job => job.status === "failed").map(job => job.error.message)).toEqual([INTERRUPTED]);
  await failInterruptedVideoJobs();
  expect((await states()).filter(job => job.status === "failed").map(job => job.error.message)).toEqual([INTERRUPTED]);
  expect((await status(now)).status).toBe("completed");
  expect(cut).toStartWith("video_ptr_");

  // A server with jobs of its own keeps them, thumbnails too.
  form = true;
  const count = made().length;
  const own = await ask("/v1/videos", { model: "film", prompt: "x" });
  expect(own).toMatchObject({ status: 200, body: { status: "queued" } });
  expect(await (await person.ask(`/v1/videos/${own.body.id}/content?variant=thumbnail`)).text()).toBe("own?variant=thumbnail");
  expect(made()).toHaveLength(count);

  // A server that is away is said at once, and leaves nothing behind.
  provider.stop();
  expect((await ask("/v1/videos", { model: "film", prompt: "x" })).status).toBe(502);
  const list = await outcomes(person);
  expect(list.filter(([, outcome]) => outcome === "success")).toHaveLength(6);
  expect((await amounts(person)).map(([, , quantity]) => quantity).sort()).toEqual([...(sent.prompt === "a lighthouse" ? ["4"] : ["5"]), null, null, null, null, null]);
}, 90_000);
