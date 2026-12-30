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

const LISTED = { questions: [{ type: "predicate", name: "billing", instructions: "Is this about billing?" }], input: "Charged twice" };
const NAMED = { questions: { billing: { type: "noul", instructions: "Is this about billing?" } }, state: "Charged twice" };

check("documents are ordered and questions decided by any provider, in the caller's own form", async () => {
  let rerankAt = "/v1/rerank";
  const provider = standInProvider({ writer: "chat", sorter: "rerank", judge: "decision" }, call => {
    if (call.path === rerankAt) return Response.json({ model: "sorter", results: [{ index: 0, relevance_score: 0.2 }, { index: 1, relevance_score: 0.8 }], usage: { total_tokens: 9 } });
    if (call.path !== "/v1/decisions" && call.path !== "/v1/systemone") return;
    // Each form is answered as its provider does, by whatever names the questions came with.
    if (Array.isArray(call.json.questions)) return Response.json({ model: "judge", usage: { input_tokens: 5, output_tokens: 1, total_tokens: 6 },
      answers: call.json.questions.map((question: any) => ({ type: "predicate", name: question.name, probability: 0.9 })) });
    if (call.json.questions.broken) return Response.json({ detail: [{ loc: ["body", "questions", "broken"], msg: "Field required", type: "missing" }] }, { status: 422 });
    return Response.json({ model: "judge", usage: { input_tokens: 5, output_tokens: 1 },
      answers: Object.fromEntries(Object.keys(call.json.questions).map(name => [name, { type: "noul", noul: 0.9 }])) });
  });
  stops.push(provider.stop);
  const person = await relayPerson("questions", provider.origin);
  const last = () => provider.calls.at(-1)!;
  const ask = async (path: string, body: object) => { const answer = await person.ask(path, body); return { status: answer.status, body: await answer.json() as any }; };

  const ranked = { model: "sorter", results: [{ index: 1, relevance_score: 0.8 }], usage: { total_tokens: 9 } };
  expect(await ask("/v1/rerank", { model: "default", query: "cats", documents: ["a", "b"], top_n: 1 })).toEqual({ status: 200, body: ranked });
  expect(last()).toMatchObject({ path: "/v1/rerank", json: { model: "sorter", query: "cats", documents: ["a", "b"], top_n: 1 } });
  // A server that has it beside its /v1 routes.
  rerankAt = "/rerank";
  expect((await ask("/v1/rerank", { model: "sorter", query: "cats", documents: ["a", "b"], top_n: 1 })).body).toEqual(ranked);
  expect(last().path).toBe("/rerank");

  // Both forms, to a provider of each: the caller always gets its own form back.
  const vendor = spyOn(vendors, "connectionVendor");
  stops.push(() => vendor.mockRestore());
  for (const [name, form, path] of [["openai", "listed", "/v1/decisions"], ["openrouter", "named", "/v1/decisions"], ["typesafe", "named", "/v1/systemone"]] as const) {
    vendor.mockReturnValue(name);
    for (const route of ["/v1/decisions", "/v1/systemone"]) {
      const listed = await ask(route, { model: "judge", ...LISTED });
      expect([listed.status, listed.body.answers]).toEqual([200, [{ type: "predicate", name: "billing", probability: 0.9 }]]);
      expect([last().path, Array.isArray(last().json.questions), last().json.model]).toEqual([path, form === "listed", "judge"]);
      const named = await ask(route, { ...NAMED });
      expect([named.status, named.body.answers]).toEqual([200, { billing: { type: "noul", noul: 0.9 } }]);
      expect([last().path, Array.isArray(last().json.questions), last().json.model]).toEqual([path, form === "listed", "judge"]);
    }
  }
  vendor.mockReturnValue("server");
  await ask("/v1/decisions", NAMED); expect(last().path).toBe("/v1/systemone");
  await ask("/v1/systemone", LISTED); expect(last().path).toBe("/v1/decisions");
  // The provider's own words when it refuses.
  expect(await ask("/v1/decisions", { ...NAMED, questions: { broken: { type: "noul" } } })).toEqual({ status: 422,
    body: { error: { type: "invalid_request_error", code: "provider_rejected_request", message: "questions.broken: Field required" } } });

  const count = provider.calls.length;
  vendor.mockReturnValue("openai");
  const box = await ask("/v1/decisions", { ...NAMED, questions: { where: { type: "box", instructions: "The cat" } } });
  expect([box.status, box.body.error.message]).toEqual([400, 'Question "where" is of type box, which this provider does not have; it takes noul, choice and score']);
  for (const [path, body, status] of [["/v1/rerank", { query: "x" }, 400], ["/v1/rerank", { model: "writer", query: "x", documents: ["a"] }, 400],
    ["/v1/decisions", {}, 400], ["/v1/decisions", { model: "sorter", ...LISTED }, 400], ["/v1/systemone", { model: "elsewhere", ...NAMED }, 404]] as const)
    expect((await ask(path, body)).status).toBe(status);
  expect(provider.calls).toHaveLength(count);

  await drainUsageWrites();
  const rows = await db.select().from(schema.usageLogs).where(and(eq(schema.usageLogs.instanceId, person.instance.id), eq(schema.usageLogs.outcome, "success")));
  expect(rows.filter(row => row.kind === "rerank").map(row => [row.unit, row.quantity, row.inputTokens])).toEqual(Array(2).fill(["searches", "1", 9]));
  expect(new Set(rows.filter(row => row.kind === "decision").map(row => `${row.unit} ${row.quantity} ${row.inputTokens} ${row.outputTokens}`))).toEqual(new Set(["tokens null 5 1"]));
}, 60_000);
