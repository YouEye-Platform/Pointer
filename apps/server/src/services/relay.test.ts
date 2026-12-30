import { afterEach, expect, spyOn, test } from "bun:test";
import { enginePool } from "./engine";
import type { SavedConnection } from "@pointer/engine";
import {
  forgetCoolingKeys, isRelayRefusal, relayConnection, relayFetch, relayHeaders, RelayTimeoutError, relayUrl, retryAfterMs, type RelayConnection,
} from "./relay";
import { readAnswer, relayFailure } from "./relay-answer";

afterEach(forgetCoolingKeys);

const saved = (row: Partial<SavedConnection>): SavedConnection => ({ name: "studio", baseUrl: "http://127.0.0.1:1/v1", adapter: "openai-chat",
  keys: ["k1"], paused: false, unreadableKey: false, headers: {}, allowPrivateNetwork: true, videoApi: false, disabled: false, ...row });
const connection = (row: Partial<RelayConnection>): RelayConnection => ({ name: "studio", owner: "alice", baseUrl: "http://127.0.0.1:1/v1",
  keys: ["k1"], headers: {}, allowPrivateNetwork: true, app: false, engineVideo: false, ...row });

test("a connection is used as it is saved; an unusable one says why", async () => {
  const rows = new Map<string, SavedConnection>();
  const read = spyOn(enginePool, "connections").mockImplementation(async () => rows);
  try {
    const refusal = async (row: Partial<SavedConnection>) => {
      rows.set("studio", saved(row));
      const result = await relayConnection("alice", "studio");
      return isRelayRefusal(result) ? result.message : undefined;
    };
    expect(await refusal({})).toBeUndefined();
    expect(await refusal({ keys: [] })).toBeUndefined();
    expect(await refusal({ adapter: "openai-responses" })).toBeUndefined();
    expect(await refusal({ disabled: true })).toContain("unavailable");
    expect(await refusal({ paused: true, keys: [] })).toContain("paused");
    expect(await refusal({ unreadableKey: true, keys: [] })).toContain("enter it again");
    expect(await refusal({ adapter: "anthropic" })).toContain("chat models only");
    expect(await refusal({ authMode: "oauth" })).toContain("chat models only");
    // Videos over it are the engine's when it says it has the route; a sign-in has none.
    for (const [row, engineVideo] of [[{ adapter: "anthropic", videoApi: true }, true], [{ adapter: "anthropic" }, false], [{ authMode: "oauth", videoApi: true }, false]] as const) {
      rows.set("studio", saved(row));
      expect(await relayConnection("alice", "studio")).toMatchObject({ code: "media_connection_unsupported", engineVideo });
    }
    rows.clear();
    expect(await relayConnection("alice", "studio")).toMatchObject({ status: 403, code: "connection_unavailable" });
  } finally { read.mockRestore(); }
});

test("a route is added to the connection's base address", () => {
  expect(relayUrl("https://api.example.test/v1/", "/embeddings")).toBe("https://api.example.test/v1/embeddings");
  expect(relayUrl("https://api.example.test/v1/chat/completions", "/audio/speech")).toBe("https://api.example.test/v1/audio/speech");
  expect(relayUrl("https://api.example.test/v1/embeddings?x=1#y", "/embeddings")).toBe("https://api.example.test/v1/embeddings");
  expect(relayUrl("http://box:8080", "/rerank")).toBe("http://box:8080/rerank");
});

test("the owner's own headers win over the key, but not over what the request is made of", () => {
  const headers = relayHeaders({ headers: { Authorization: "Token abc", "Content-Type": "text/plain", Host: "elsewhere", "x-team": "red" } }, "k1", "application/json");
  expect(headers.get("authorization")).toBe("Token abc");
  expect(headers.get("content-type")).toBe("application/json");
  expect(headers.has("host")).toBe(false);
  expect(headers.get("x-team")).toBe("red");
  expect(relayHeaders({ headers: {} }, undefined).has("authorization")).toBe(false);
});

test("a refused or limited key gives way to the next one and is passed over until its time is up", async () => {
  const used: string[] = [];
  const status: Record<string, number> = { k1: 429, k2: 200, k3: 200 };
  let said: string | undefined;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const key = request.headers.get("authorization")!.slice(7);
    used.push(key);
    expect(await request.text()).toBe("{\"a\":1}");
    return Response.json(said ? { key, error: said } : { key }, { status: status[key], headers: status[key] === 429 ? { "retry-after": "120" } : {} });
  } });
  try {
    const url = `http://127.0.0.1:${server.port}/v1/embeddings`;
    const pool = connection({ keys: ["k1", "k2", "k3"] });
    const send = () => relayFetch(pool, url, { body: new TextEncoder().encode("{\"a\":1}"), contentType: "application/json" });
    expect(await (await send()).json()).toEqual({ key: "k2" });
    expect(await (await send()).json()).toEqual({ key: "k2" });
    expect(used).toEqual(["k1", "k2", "k2"]);
    // Every key refused: the last answer is given as it is, and next time the one free soonest is asked.
    status.k2 = 401; status.k3 = 401;
    expect((await send()).status).toBe(401);
    used.length = 0;
    expect((await send()).status).toBe(429);
    expect(used).toEqual(["k1"]);
    // Another person's connection with the same key has its own memory.
    used.length = 0;
    status.k1 = 200;
    expect((await relayFetch({ ...pool, owner: "bob" }, url, { body: "{\"a\":1}" })).status).toBe(200);
    expect(used).toEqual(["k1"]);
    // An error that no other key would change is not tried again, and its answer stays whole.
    status.k1 = 400; used.length = 0; forgetCoolingKeys();
    const refused = await send();
    expect([refused.status, await refused.json()]).toEqual([400, { key: "k1" }]);
    expect(used).toEqual(["k1"]);
    // Some say only in words that it was the key.
    said = "Incorrect API key provided: xa***"; used.length = 0; status.k2 = 200;
    expect((await send()).status).toBe(200);
    expect(used).toEqual(["k1", "k2"]);
  } finally { await server.stop(true); }
});

test("only an allowed address is reached, a redirect is refused and a silent provider ends", async () => {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === "/away") return Response.redirect("http://127.0.0.1:1/", 302);
    return new Promise<Response>(() => {});
  } });
  try {
    const url = `http://127.0.0.1:${server.port}`;
    await expect(relayFetch(connection({ allowPrivateNetwork: false }), `${url}/x`)).rejects.toThrow("not allowed");
    await expect(relayFetch(connection({ allowPrivateNetwork: false }), `https://127.0.0.1:${server.port}/x`)).rejects.toThrow("not allowed");
    await expect(relayFetch(connection({}), "http://169.254.169.254/latest")).rejects.toThrow("not allowed");
    await expect(relayFetch(connection({}), `${url}/away`)).rejects.toThrow("redirects");
    await expect(relayFetch(connection({}), `${url}/silent`, { headerTimeoutMs: 100 })).rejects.toBeInstanceOf(RelayTimeoutError);
    const abort = new AbortController();
    setTimeout(() => abort.abort(new Error("gone")), 50);
    await expect(relayFetch(connection({}), `${url}/silent`, { signal: abort.signal })).rejects.toThrow("gone");
  } finally { await server.stop(true); }
});

test("Retry-After is read as seconds or a date", () => {
  expect(retryAfterMs("30")).toBe(30_000);
  expect(retryAfterMs("Thu, 01 Jan 2026 00:01:00 GMT", Date.parse("2026-01-01T00:00:00Z"))).toBe(60_000);
  expect(retryAfterMs("soon")).toBeUndefined();
  expect(retryAfterMs(null)).toBeUndefined();
});

test("an answer is read up to its limit and while it goes on", async () => {
  expect(await readAnswer(new Response("abc"), 3)).toEqual(new Uint8Array([97, 98, 99]));
  await expect(readAnswer(new Response("abcd"), 3)).rejects.toThrow("too large");
  await expect(readAnswer(new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(1)); } })), 3, 50)).rejects.toThrow("stopped");
});

test("a provider's refusal of the connection's key never looks like the caller's own", () => {
  expect(relayFailure(401, { error: { message: "Incorrect API key provided: sk-abc***" } }, "m", "embedding"))
    .toEqual({ status: 502, code: "provider_key_refused", message: "The provider refused the key of this connection" });
  for (const [status, body] of [[400, { error: "Incorrect API key provided: xa***" }], [403, { error: { code: "invalid_api_key", message: "xa***" } }]] as const)
    expect(relayFailure(status, body, "m", "embedding")).toMatchObject({ status: 502, code: "provider_key_refused", message: "The provider refused the key of this connection" });
  expect(relayFailure(402, {}, "m", "embedding")).toMatchObject({ status: 402, code: "provider_out_of_credit" });
  expect(relayFailure(404, {}, "Finder", "embedding").message).toBe("The provider of Finder does not answer /v1/embeddings");
  expect(relayFailure(400, { error: { message: "too\nlong" } }, "m", "embedding")).toMatchObject({ status: 400, message: "too long" });
  expect(relayFailure(500, { error: "boom" }, "m", "embedding")).toMatchObject({ status: 502, message: "The provider answered with an error: boom" });
});
