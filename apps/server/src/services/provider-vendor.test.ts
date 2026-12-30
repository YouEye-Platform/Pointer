import { expect, test } from "bun:test";
import { servableItem } from "./catalog-availability";
import { MODEL_KINDS } from "./model-kind";
import { servedKinds } from "./provider-vendor";

test("what a connection can be used for follows how it is reached", () => {
  const row = { adapter: "openai-chat", baseUrl: "https://models.example.com/v1" };
  expect(servedKinds(row)).toEqual(MODEL_KINDS);
  expect(servedKinds({ ...row, adapter: "openai-responses", authMode: "key" })).toEqual(MODEL_KINDS);
  expect(servedKinds({ ...row, adapter: "openai-responses", authMode: "forward" })).toEqual(["chat"]);
  expect(servedKinds({ ...row, adapter: "anthropic" })).toEqual(["chat"]);
  // The engine makes videos over a custom endpoint that has OpenAI's route for them, whatever it chats with.
  expect(servedKinds({ ...row, adapter: "anthropic", videoApi: true })).toEqual(["chat", "video"]);
  const xai = { ...row, adapter: "openai-responses", baseUrl: "https://api.x.ai/v1" };
  expect(servedKinds({ ...xai, authMode: "oauth" })).toEqual(["chat"]);
  expect(servedKinds({ ...xai, authMode: "key" })).toEqual(MODEL_KINDS);
});

test("a model is available for a job only over a connection that can be used for it", () => {
  const route = (providerId: string, ...accounts: string[]) => ({ providerId, available: accounts.length > 0, accounts: accounts.map(id => ({ id })) });
  const item = { kind: "image", alsoKinds: ["chat"], available: true, availableProviderCount: 2, providers: [route("a", "sign-in"), route("b", "sign-in", "key"), route("c")] };
  const serves = (account: string, job: string) => account === "key" || job === "chat";
  expect(servableItem(item, serves, "image")).toEqual({ ...item, availableProviderCount: 1,
    providers: [{ ...route("a", "sign-in"), accounts: [], available: false }, route("b", "key"), route("c")] });
  expect(servableItem(item, serves, "chat")).toBe(item);
  // Without a job, any of them will do.
  expect(servableItem(item, serves)).toBe(item);
  expect(servableItem({ ...item, alsoKinds: undefined, providers: [route("a", "sign-in")] }, serves).available).toBe(false);
});
