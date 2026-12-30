import { afterAll, expect, test } from "bun:test";
import { enginePool } from "../services/engine";
import { keyStatesSaved } from "../services/key-state";
import { forgetCoolingKeys } from "../services/relay";
import { drainUsageWrites } from "../services/usage-telemetry";
import { relayPerson, standInProvider } from "./relay-test-fixture";

const check = process.env.POINTER_ENGINE_POSTGRES_TEST === "1" ? test : test.skip;
const stops: (() => unknown)[] = [];
afterAll(async () => { await drainUsageWrites(); await enginePool.stop(); for (const stop of stops) await stop(); });

check("a refused key and used-up credit show on the connection until an answer or another key clears them", async () => {
  let refuse: Response | undefined;
  const provider = standInProvider({ writer: "chat", vectors: "embedding" }, call => {
    if (refuse) return refuse.clone();
    if (call.path === "/v1/embeddings") return Response.json({ data: [{ index: 0, embedding: [0.1] }], usage: { prompt_tokens: 1 } });
    if (call.path === "/v1/chat/completions") return Response.json({ id: "c", object: "chat.completion", model: "writer",
      choices: [{ index: 0, message: { role: "assistant", content: "Hello" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  });
  stops.push(provider.stop);
  const person = await relayPerson("key-state", provider.origin);
  const state = async () => {
    await keyStatesSaved();
    return (await person.own("/api/connections/providers") as { name: string; keyState?: string }[]).find(row => row.name === "studio")!.keyState;
  };
  const embed = async () => { forgetCoolingKeys(); return (await person.ask("/v1/embeddings", { model: "vectors", input: "a" })).status; };
  const chat = async () => (await person.ask("/v1/chat/completions", { model: "writer", messages: [{ role: "user", content: "Hi" }] })).status;
  const says = (status: number, code?: string) => Response.json({ error: { message: "no", ...(code ? { code } : {}) } }, { status });

  expect(await state()).toBeUndefined();
  refuse = says(401, "invalid_api_key");
  expect(await embed()).toBe(502);
  expect(await state()).toBe("refused");
  refuse = undefined;
  expect(await embed()).toBe(200);
  expect(await state()).toBeUndefined();

  refuse = says(402);
  expect(await embed()).toBe(402);
  expect(await state()).toBe("no_credit");
  // What says nothing about the key changes nothing.
  refuse = says(500);
  await embed();
  expect(await state()).toBe("no_credit");

  refuse = says(401, "invalid_api_key");
  expect(await chat()).toBeGreaterThanOrEqual(400);
  expect(await state()).toBe("refused");
  refuse = undefined;
  await person.own("/api/connections/providers/keys", "POST", { name: "studio", key: "another-key" });
  expect(await state()).toBeUndefined();
  expect(await chat()).toBe(200);
  expect(await state()).toBeUndefined();

  const detail = await person.own(`/api/provider-accounts/${person.account.id}`);
  expect(detail.servedKinds).toContain("embedding");
  expect(detail.models.map((model: any) => [model.rawModelId, model.kinds]).sort()).toEqual([["vectors", ["embedding"]], ["writer", ["chat"]]]);
}, 60_000);
