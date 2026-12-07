import { test } from "node:test";
import assert from "node:assert/strict";
import { kindOf, moveWithinSection, splitByKind } from "./model-kind";

const entries = [
  { id: "film", kind: "video" as const },
  { id: "writer", kind: "chat" as const },
  { id: "painter", kind: "image" as const },
  { id: "older", kind: undefined },
  { id: "ears", kind: "speech" as const },
  { id: "voice", kind: "tts" as const },
];

test("a missing or unknown kind reads as chat", () => {
  assert.equal(kindOf({}), "chat");
  assert.equal(kindOf({ kind: null }), "chat");
  assert.equal(kindOf({ kind: "music" as never }), "chat");
  assert.equal(kindOf({ kind: "video" }), "video");
});

test("the group editor shows chat models first and media models in their own section", () => {
  const { chat, media } = splitByKind(entries);
  assert.deepEqual(chat.map(entry => entry.id), ["writer", "older"]);
  // Text to speech is never a chat model: it sits with the media models.
  assert.deepEqual(media.map(entry => entry.id), ["film", "painter", "ears", "voice"]);
});

test("moving an entry swaps it with its neighbour in the same section only", () => {
  assert.deepEqual(moveWithinSection(entries, "older", -1), ["film", "older", "painter", "writer", "ears", "voice"]);
  assert.deepEqual(moveWithinSection(entries, "painter", 1), ["film", "writer", "ears", "older", "painter", "voice"]);
  assert.deepEqual(moveWithinSection(entries, "film", 1), ["painter", "writer", "film", "older", "ears", "voice"]);
  assert.equal(moveWithinSection(entries, "writer", -1), null);
  assert.deepEqual(moveWithinSection(entries, "ears", 1), ["film", "writer", "painter", "older", "voice", "ears"]);
  assert.equal(moveWithinSection(entries, "voice", 1), null);
  assert.equal(moveWithinSection(entries, "missing", 1), null);
});
