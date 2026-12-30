import { expect, test } from "bun:test";
import { keyStateOf } from "./key-answer";

test("an answer says whether the key works, is refused or has no credit, or nothing about it", () => {
  expect(keyStateOf(200)).toBeNull();
  expect(keyStateOf(401)).toBe("refused");
  // A stream that began well ends with the provider's code.
  expect(keyStateOf(502, { code: "authentication_error" })).toBe("refused");
  expect(keyStateOf(400, { message: "API key not valid. Please pass a valid API key." })).toBe("refused");
  expect(keyStateOf(400, { message: "Incorrect API key provided: sk-1***9" })).toBe("refused");
  expect(keyStateOf(402)).toBe("no_credit");
  expect(keyStateOf(429, { code: "insufficient_quota" })).toBe("no_credit");
  for (const [status, said] of [[429, {}], [403, {}], [400, { message: "The size is not valid" }], [500, {}], [404, { code: "model_not_found" }]] as const)
    expect(keyStateOf(status, said)).toBeUndefined();
});
