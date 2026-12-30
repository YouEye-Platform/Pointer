import assert from "node:assert/strict";
import { test } from "node:test";
import { connectionFix, connectionTone, keyConnection } from "./provider-state";

test("a key counts as connected until the provider says otherwise", () => {
  assert.deepEqual(keyConnection(true, {}), { setup: true, label: "Connected" });
  assert.deepEqual(keyConnection(true, { keyState: null, hasApiKey: true }), { setup: true, label: "Connected" });
  assert.deepEqual(keyConnection(false, { keyState: "refused" }), { setup: false, label: "Key required" });
});

test("a refused key and an empty balance ask for different things", () => {
  const refused = keyConnection(true, { keyState: "refused", hasApiKey: true }).label;
  const empty = keyConnection(true, { keyState: "no_credit", hasApiKey: true }).label;
  assert.equal(refused, "Key refused");
  assert.equal(empty, "Out of credit");
  assert.equal(connectionTone(refused), "warning");
  assert.equal(connectionTone(empty), "warning");
  assert.equal(connectionFix(refused), "Add a key");
  assert.equal(connectionFix(empty), undefined);
});

test("a server that refuses because no key was given needs one", () => {
  assert.equal(keyConnection(true, { keyState: "refused", hasApiKey: false }).label, "Key required");
});
