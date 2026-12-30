import { afterAll, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import { enginePool } from "../services/engine";
import { drainUsageWrites } from "../services/usage-telemetry";
import { relayPerson, standInProvider } from "./relay-test-fixture";

const check = process.env.POINTER_ENGINE_POSTGRES_TEST === "1" ? test : test.skip;
let stop: (() => unknown) | undefined;
afterAll(async () => { await drainUsageWrites(); await enginePool.stop(); await stop?.(); });

type Entry = { id: string; rawModelId: string; kind: string; kinds: string[]; modelKinds: string[]; hiddenAliases: string[] };

check("a group keeps one list per job: a second job is added by hand, ordered and removed on its own", async () => {
  const provider = standInProvider({ "finder-small": "embedding", luna: "chat", writer: "chat", judge: "decision" }, call =>
    call.path === "/v1/chat/completions" ? Response.json({ id: "c", object: "chat.completion", created: 1, model: call.json.model,
      choices: [{ index: 0, message: { role: "assistant", content: `by ${call.json.model}` }, finish_reason: "stop" }] }) : undefined);
  stop = provider.stop;
  const person = await relayPerson("jobs", provider.origin, { group: ["finder-small", "luna", "writer", "judge"] });
  const entries = async () => (await person.group()).entries as Entry[];
  const entry = async (id: string) => (await entries()).find(row => row.rawModelId === id)!;
  const list = async (kind: string) => (await entries()).filter(row => row.kinds.includes(kind)).map(row => row.rawModelId);
  const base = `/api/groups/${person.groupId}/entries`;
  const chat = async (model: string) => (await (await person.ask("/v1/chat/completions", { model, messages: [{ role: "user", content: "hi" }] })).json() as any).choices[0].message.content;

  // As a group from before there were lists: no row says which lists it is in, and nothing is missing.
  const stored = await db.select({ kinds: schema.modelGroupEntries.kinds }).from(schema.modelGroupEntries).where(eq(schema.modelGroupEntries.groupId, person.groupId));
  expect(stored.map(row => row.kinds)).toEqual([null, null, null, null]);
  expect((await entries()).map(row => row.rawModelId)).toEqual(["finder-small", "luna", "writer", "judge"]);
  expect((await entry("luna")).hiddenAliases).toContain("default");
  // The embedding model is first in the group; the chat names still belong to the chat models.
  expect([await chat("default"), await chat("utility"), await chat("secondary")]).toEqual(["by luna", "by luna", "by writer"]);

  // A model that also decides is not used for it until someone says so, and a model that cannot is refused.
  const luna = (await person.models()).get("luna")!;
  await person.own(`/api/provider-accounts/${person.account.id}/model-kinds`, "PUT", { providerModelKey: luna.id, kinds: ["chat", "decision"] });
  expect(await list("decision")).toEqual(["judge"]);
  expect((await entry("luna")).modelKinds).toEqual(["chat", "decision"]);
  expect((await person.add("writer", { kind: "decision" }, 409)).code).toBe("model_kind_mismatch");
  await person.add("luna", { kind: "decision" });
  expect(await list("decision")).toEqual(["luna", "judge"]);
  expect((await person.add("luna", { kind: "decision" }, 409)).code).toBe("model_route_already_in_group");
  // It is still one row, and the names of the chat models are where they were.
  expect(await entries()).toHaveLength(4);
  expect((await entry("luna")).hiddenAliases).toContain("default");

  // One list moves, the others stay.
  await person.own(`${base}/reorder`, "PUT", { kind: "decision", entryIds: [(await entry("judge")).id, (await entry("luna")).id] });
  expect([await list("decision"), await list("chat"), await list("embedding")]).toEqual([["judge", "luna"], ["luna", "writer"], ["finder-small"]]);
  await person.own(`${base}/reorder`, "PUT", { kind: "chat", entryIds: [(await entry("writer")).id, (await entry("luna")).id] });
  expect([await list("decision"), await list("chat")]).toEqual([["judge", "luna"], ["writer", "luna"]]);
  expect(await chat("default")).toBe("by writer");
  expect((await person.own(`${base}/reorder`, "PUT", { kind: "chat", entryIds: [(await entry("writer")).id] }, 409)).code).toBe("stale_group_order");

  // Taken from one list it stays in the other; from its last list it leaves the group.
  const id = (await entry("luna")).id;
  await person.own(`${base}/${id}?kind=chat`, "DELETE");
  expect([await list("decision"), await list("chat")]).toEqual([["judge", "luna"], ["writer"]]);
  expect((await person.ask("/v1/chat/completions", { model: "luna", messages: [{ role: "user", content: "hi" }] })).status).toBe(400);
  await person.own(`${base}/${id}?kind=chat`, "DELETE", undefined, 404);
  await person.own(`${base}/${id}?kind=smell`, "DELETE", undefined, 400);
  await person.own(`${base}/${id}?kind=decision`, "DELETE");
  expect((await entries()).map(row => row.rawModelId).sort()).toEqual(["finder-small", "judge", "writer"]);

  // The group says who uses it, and how many models each list has.
  expect((await person.group()).usedBy).toEqual([{ instanceId: person.instance.id, name: "Notes" }]);
  const [summary] = (await person.own("/api/groups")).filter((row: any) => row.id === person.groupId);
  expect(summary.kindCounts).toEqual({ embedding: 1, chat: 1, decision: 1 });
}, 120_000);
