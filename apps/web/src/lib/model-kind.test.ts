import { test } from "node:test";
import assert from "node:assert/strict";
import { chatMeasures, firstChoice, jobLists, kindOf, movedInList, readsTokens, typeCounts } from "./model-kind";

test("a missing or unknown kind reads as chat", () => {
  assert.equal(kindOf({}), "chat");
  assert.equal(kindOf({ kind: null }), "chat");
  assert.equal(kindOf({ kind: "music" as never }), "chat");
  assert.equal(kindOf({ kind: "video" }), "video");
});

const entry = (id: string, extra: object = {}) => ({ id, enabled: true, providerAvailable: true, ...extra });

test("a group is one list per job, and a model can be in two", () => {
  const lists = jobLists([entry("film", { kind: "video" }), entry("writer", { kind: "chat", kinds: ["chat", "decision"] }), entry("older"), entry("finder", { kinds: ["embedding"] })]);
  assert.deepEqual(lists.map(list => [list.kind, list.entries.map(row => row.id)]),
    [["chat", ["writer", "older"]], ["video", ["film"]], ["embedding", ["finder"]], ["decision", ["writer"]]]);
});

test("moving a model changes its own list only", () => {
  const list = [entry("a"), entry("b"), entry("c")];
  assert.deepEqual(movedInList(list, "b", -1), ["b", "a", "c"]);
  assert.deepEqual(movedInList(list, "b", 1), ["a", "c", "b"]);
  assert.equal(movedInList(list, "a", -1), null);
  assert.equal(movedInList(list, "c", 1), null);
  assert.equal(movedInList(list, "missing", 1), null);
});

test("the first choice is on, connected and still does the job", () => {
  const list = [entry("off", { enabled: false }), entry("away", { providerAvailable: false }), entry("changed", { modelKinds: ["embedding"] }), entry("good", { modelKinds: ["chat"] })];
  assert.equal(firstChoice(list, "chat")?.id, "good");
  assert.equal(firstChoice(list.slice(0, 2), "chat"), undefined);
});

test("a provider's models are counted once each, by their main type", () => {
  assert.deepEqual(typeCounts([{ kinds: ["embedding"] }, { kinds: ["chat", "decision"] }, { kinds: [] }, { kinds: ["image"] }]),
    [{ kind: "chat", count: 2 }, { kind: "image", count: 1 }, { kind: "embedding", count: 1 }]);
});

test("a type shows only the measures that say something about it", () => {
  assert.deepEqual((["", "chat", "decision", "embedding", "rerank", "image", "video", "speech", "tts"] as const).filter(chatMeasures), ["", "chat", "decision"]);
  assert.deepEqual((["", "chat", "decision", "embedding", "rerank", "image", "video", "speech", "tts"] as const).filter(readsTokens), ["", "chat", "decision", "embedding", "rerank"]);
});
