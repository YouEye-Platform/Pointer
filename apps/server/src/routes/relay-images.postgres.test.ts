import { afterAll, expect, spyOn, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db";
import { enginePool } from "../services/engine";
import * as vendors from "../services/provider-vendor";
import { drainUsageWrites } from "../services/usage-telemetry";
import { relayPerson, standInProvider } from "./relay-test-fixture";

const check = process.env.POINTER_ENGINE_POSTGRES_TEST === "1" ? test : test.skip;
const stops: (() => unknown)[] = [];
afterAll(async () => { await drainUsageWrites(); await enginePool.stop(); for (const stop of stops) await stop(); });

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
const b64 = Buffer.from(png).toString("base64");
const pngUrl = `data:image/png;base64,${b64}`;

check("pictures are made and edited by any provider, in the form it reads", async () => {
  let made: object = { created: 1, data: [{ b64_json: b64 }] };
  const provider = standInProvider({ writer: "chat", brush: "image", pencil: "image" }, call => {
    if (call.path === "/generated-images/one.png") return new Response(png);
    if (call.method === "POST" && (call.path.startsWith("/v1/images"))) return Response.json(made);
  });
  stops.push(provider.stop);
  const person = await relayPerson("pictures", provider.origin, { group: ["writer", "brush", "pencil"] });
  const run = spyOn(enginePool, "run");
  stops.push(() => run.mockRestore());
  const last = () => provider.calls.at(-1)!;
  const ask = async (path: string, body: object) => { const answer = await person.ask(path, body); return { status: answer.status, body: await answer.json() as any }; };

  // A server app: `default` is the group's first image model, and an address on the app itself becomes the picture.
  expect(await ask("/v1/images/generations", { model: "default", prompt: "a lighthouse", size: "512x512", steps: 4 })).toEqual({ status: 200, body: made });
  expect(last()).toMatchObject({ path: "/v1/images/generations", json: { model: "brush", prompt: "a lighthouse", size: "512x512", steps: 4 } });
  made = { created: 2, data: [{ url: `${provider.origin}/generated-images/one.png` }] };
  expect((await ask("/v1/images/generations", { model: "pencil", prompt: "a lighthouse" })).body).toEqual({ created: 2, data: [{ b64_json: b64, media_type: "image/png" }] });
  expect(provider.calls.at(-2)!.json.model).toBe("pencil");

  // An edit, as a form and as JSON: this provider gets a form both times.
  made = { created: 3, data: [{ b64_json: b64 }] };
  const form = new FormData();
  form.set("model", "brush"); form.set("prompt", "add a hat"); form.set("image", new File([png], "in.png", { type: "image/png" }));
  for (const body of [form, { model: "brush", prompt: "add a hat", images: [{ image_url: pngUrl }] }]) {
    expect((await ask("/v1/images/edits", body)).status).toBe(200);
    expect(last().path).toBe("/v1/images/edits");
    expect([last().form!.get("model"), last().form!.get("prompt"), (last().form!.get("image") as File).size]).toEqual(["brush", "add a hat", png.length]);
  }

  // OpenRouter has one address for both, and says what a picture cost.
  const vendor = spyOn(vendors, "connectionVendor").mockReturnValue("openrouter");
  try {
    made = { created: 4, data: [{ b64_json: b64, media_type: "image/png" }], usage: { prompt_tokens: 3, completion_tokens: 9, cost: 0.04 } };
    expect((await ask("/v1/images/generations", { model: "brush", prompt: "a lighthouse" })).body).toEqual(made);
    expect(last()).toMatchObject({ path: "/v1/images", json: { model: "brush", prompt: "a lighthouse" } });
    expect((await ask("/v1/images/edits", form)).status).toBe(200);
    expect(last()).toMatchObject({ path: "/v1/images", json: { model: "brush", prompt: "add a hat", input_references: [{ type: "image_url", image_url: { url: pngUrl } }] } });
    // Refused here, with the reason, before anything is paid for.
    const count = provider.calls.length;
    form.set("mask", new File([png], "mask.png", { type: "image/png" }));
    expect((await ask("/v1/images/edits", form)).body.error.message).toContain("no mask");
    expect(provider.calls).toHaveLength(count);
  } finally { vendor.mockRestore(); }

  const count = provider.calls.length;
  for (const [path, body, status] of [
    ["/v1/images/generations", { model: "writer", prompt: "x" }, 400], ["/v1/images/generations", { model: "elsewhere", prompt: "x" }, 404],
    ["/v1/images/generations", { model: "brush" }, 400], ["/v1/images/edits", { model: "brush", prompt: "x" }, 400],
  ] as const) expect((await ask(path, body)).status).toBe(status);
  expect(provider.calls).toHaveLength(count);
  expect(run).not.toHaveBeenCalled();

  // One picture each; only the two OpenRouter answers said what they cost.
  await drainUsageWrites();
  const amounts = (await db.select().from(schema.usageLogs).where(and(eq(schema.usageLogs.instanceId, person.instance.id), eq(schema.usageLogs.outcome, "success"))).orderBy(schema.usageLogs.createdAt))
    .map(row => [row.kind, row.unit, Number(row.quantity), row.costUsd === null ? null : Number(row.costUsd)]);
  expect(amounts).toEqual([...Array(4).fill(["image", "pictures", 1, null]), ...Array(2).fill(["image", "pictures", 1, 0.04])]);
}, 60_000);
