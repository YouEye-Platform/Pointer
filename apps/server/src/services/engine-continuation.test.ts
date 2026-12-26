import { expect, test } from "bun:test";
import { ContinuationScope } from "./engine-continuation";

test("conversation identity is stable on retry and separated by owner, instance and child", () => {
  const make = (owner: string, instance: string, id: string, request = "request-one") =>
    new ContinuationScope("fixture-secret", owner, instance)
      .requestHeaders(new Headers({ "x-opencode-session": id }), request).get("session_id");
  const root = make("owner", "app", "crew-session");
  expect(root).toBe(make("owner", "app", "crew-session", "request-two"));
  expect(root).not.toBe(make("other-owner", "app", "crew-session"));
  expect(root).not.toBe(make("owner", "other-app", "crew-session"));
  expect(root).not.toBe(make("owner", "app", "crew-session:child"));
  expect(root).not.toContain("crew-session");
});

test("headers retain protocol features without forwarding credentials or arbitrary metadata", () => {
  const scope = new ContinuationScope("fixture-secret", "owner", "app");
  const result = scope.requestHeaders(new Headers({ authorization: "Bearer private-fixture", "x-api-key": "private-fixture",
    "session_id": "native-child", "anthropic-beta": "fixture-beta", "anthropic-version": "2023-06-01",
    cookie: "fixture-cookie", "x-unknown": "fixture" }), "request");
  expect(result.get("anthropic-beta")).toBe("fixture-beta");
  expect(result.get("session_id")).toBe(result.get("x-opencode-session"));
  for (const name of ["authorization", "x-api-key", "cookie", "x-unknown"]) expect(result.has(name)).toBe(false);
  const invalid = new Headers({ "x-opencode-session": "../invalid-session" });
  expect(scope.requestHeaders(invalid, "one").get("session_id"))
    .not.toBe(scope.requestHeaders(invalid, "two").get("session_id"));
});

test("only the fact that a caller is OpenCode 1 is forwarded, never its own User-Agent", () => {
  const scope = new ContinuationScope("fixture-secret", "owner", "app");
  const sent = (agent: string) => scope.requestHeaders(new Headers({ "user-agent": agent }), "request").get("user-agent");
  for (const agent of ["opencode/1", "opencode/1.19.6", "opencode/1.19.6 (linux; private-host)", "opencode/1.20.0-beta.1 ai-sdk"])
    expect(sent(agent)).toBe("opencode/1");
  for (const agent of ["opencode/2.0.0", "opencode/10.1", "opencode/1.19.6.4", "curl/8.0 opencode/1.19.6", "Mozilla/5.0"])
    expect(sent(agent)).toBeNull();
  expect(scope.requestHeaders(new Headers(), "request").has("user-agent")).toBe(false);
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
