import assert from "node:assert/strict";
import { test } from "node:test";
import { keyPageLink, webLink } from "./web-link";

test("only https pages become links", () => {
  assert.equal(webLink("https://provider.example/keys"), "https://provider.example/keys");
  for (const value of [undefined, "", "http://provider.example", "javascript:alert(1)", "not a link"]) {
    assert.equal(webLink(value), undefined);
    assert.equal(keyPageLink(value), undefined);
  }
});

test("a key page opens without referral codes and keeps what it needs", () => {
  assert.equal(keyPageLink("https://provider.example/?utm_source=affiliate&utm_content=aff_1&ref=abc"), "https://provider.example/");
  assert.equal(keyPageLink("https://provider.example/register?aff=ABC"), "https://provider.example/register");
  assert.equal(keyPageLink("https://provider.example/console?tab=api#/api"), "https://provider.example/console?tab=api#/api");
  assert.equal(keyPageLink("https://provider.example/?to=/:account/ai/workers-ai"), "https://provider.example/?to=/:account/ai/workers-ai");
});
