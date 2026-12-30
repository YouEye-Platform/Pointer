import { expect, test } from "bun:test";
import { ContinuationScope } from "./engine-continuation";

test("conversation identity is stable on retry and separated by owner, instance and child", () => {
  const make = (owner: string, instance: string, id: string) =>
    new ContinuationScope("fixture-secret", owner, instance)
      .requestHeaders(new Headers({ "x-opencode-session": id })).get("session_id");
  const root = make("owner", "app", "crew-session");
  expect(root).toBe(make("owner", "app", "crew-session"));
  expect(root).not.toBe(make("other-owner", "app", "crew-session"));
  expect(root).not.toBe(make("owner", "other-app", "crew-session"));
  expect(root).not.toBe(make("owner", "app", "crew-session:child"));
  expect(root).not.toContain("crew-session");
});

test("headers retain protocol features without forwarding credentials or arbitrary metadata", () => {
  const scope = new ContinuationScope("fixture-secret", "owner", "app");
  const result = scope.requestHeaders(new Headers({ authorization: "Bearer private-fixture", "x-api-key": "private-fixture",
    "session_id": "native-child", "anthropic-beta": "fixture-beta", "anthropic-version": "2023-06-01",
    cookie: "fixture-cookie", "x-unknown": "fixture" }));
  expect(result.get("anthropic-beta")).toBe("fixture-beta");
  expect(result.get("session_id")).toBe(result.get("x-opencode-session"));
  for (const name of ["authorization", "x-api-key", "cookie", "x-unknown"]) expect(result.has(name)).toBe(false);
  // A header that cannot be a conversation id is none.
  expect(scope.requestHeaders(new Headers({ "x-opencode-session": "../invalid-session" })).has("session_id")).toBe(false);
});

test("without a conversation header the body names it: its cache key or Claude Code's session", () => {
  const scope = new ContinuationScope("fixture-secret", "owner", "app");
  const session = (body: Record<string, unknown>, headers: Record<string, string> = {}, of = scope, path = "/responses") => {
    const result = of.requestHeaders(new Headers(headers), path, body);
    expect(result.get("x-opencode-session")).toBe(result.get("session_id"));
    return result.get("session_id");
  };
  const key = session({ prompt_cache_key: "chat-1", input: "first" });
  expect(key).toMatch(/^ptr_session_[A-Za-z0-9_-]{43}$/);
  expect(session({ prompt_cache_key: "chat-1", input: "second" })).toBe(key);
  expect(session({ prompt_cache_key: "chat-2" })).not.toBe(key);
  expect(session({ prompt_cache_key: "chat-1" }, {}, new ContinuationScope("fixture-secret", "owner", "other-app"))).not.toBe(key);
  expect(session({ prompt_cache_key: "chat-1" }, {}, new ContinuationScope("fixture-secret", "other-owner", "app"))).not.toBe(key);

  const claude = (user_id: unknown) => session({ metadata: { user_id } }, {}, scope, "/messages");
  const account = claude('{"device_id":"d","session_id":"s-1"}');
  expect(account).not.toBe(key);
  // Its token of each turn is no other conversation.
  expect(claude('{"device_id":"d","session_id":"s-1","tk":"turn-1"}')).toBe(account);
  expect(claude('{"device_id":"d","session_id":"s-1","tk":"turn-2"}')).toBe(account);
  expect(claude('{"device_id":"d","session_id":"s-2","tk":"turn-2"}')).not.toBe(account);
  expect(claude("user_a_session_1")).toBe(claude("user_a_session_1"));
  expect(claude("user_a_session_1")).not.toBe(claude("user_a_session_2"));
  for (const nothing of ["", "  ", 7, null, undefined]) expect(claude(nothing)).toBeNull();
  // Elsewhere metadata is the app's own: a user of it may have many conversations.
  expect(session({ metadata: { user_id: "user-1" }, prompt_cache_key: "chat-1" }, {}, scope, "/chat/completions")).toBe(key);
  expect(session({ metadata: { user_id: "user-1" } }, {}, scope, "/chat/completions")).toBeNull();

  // A header wins, whatever the body says, and a header's id is never a body's.
  const header = session({}, { session_id: "chat-1" });
  expect(session({ prompt_cache_key: "chat-1", metadata: { user_id: "u" } }, { session_id: "chat-1" })).toBe(header);
  expect(header).not.toBe(key);
  // Nothing names one: nothing is sent, so the engine gives the request its own.
  for (const body of [{}, { metadata: null }, { metadata: "x" }, { prompt_cache_key: 5 }, { user: "somebody" }])
    expect(session(body)).toBeNull();
});

test("only the fact that a caller is OpenCode 1 is forwarded, never its own User-Agent", () => {
  const scope = new ContinuationScope("fixture-secret", "owner", "app");
  const sent = (agent: string) => scope.requestHeaders(new Headers({ "user-agent": agent })).get("user-agent");
  for (const agent of ["opencode/1", "opencode/1.19.6", "opencode/1.19.6 (linux; private-host)", "opencode/1.20.0-beta.1 ai-sdk"])
    expect(sent(agent)).toBe("opencode/1");
  for (const agent of ["opencode/2.0.0", "opencode/10.1", "opencode/1.19.6.4", "curl/8.0 opencode/1.19.6", "Mozilla/5.0"])
    expect(sent(agent)).toBeNull();
  expect(scope.requestHeaders(new Headers()).has("user-agent")).toBe(false);
});

test("video handles open only for the instance they were given to", () => {
  const scope = new ContinuationScope("fixture-secret", "owner", "instance-a");
  const handle = scope.encodeVideo("video_ocx_engine-handle");
  expect(handle).toMatch(/^video_ptr_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  expect(scope.decodeVideo(handle)).toBe("video_ocx_engine-handle");
  expect(() => new ContinuationScope("fixture-secret", "owner", "instance-b").decodeVideo(handle)).toThrow("Invalid video handle");
  expect(() => scope.decodeVideo("video_ocx_engine-handle")).toThrow("Invalid video handle");
  // A response continuation handle is not a video handle, and the other way round.
  const response = scope.encode("resp_engine");
  expect(() => scope.decodeVideo(response.replace("resp_ptr_", "video_ptr_"))).toThrow("Invalid video handle");
  expect(() => scope.decode(handle.replace("video_ptr_", "resp_ptr_"))).toThrow("Invalid continuation handle");
});
