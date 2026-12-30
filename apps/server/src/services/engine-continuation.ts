import { createHmac, timingSafeEqual } from "node:crypto";

// The form the pinned engine recognizes (its protocols/forced-tool-choice.ts).
const OPENCODE_1 = /^opencode\/1(?:\.\d+){0,2}(?:[-+][0-9A-Za-z.+-]+)?(?:\s|$)/;

/**
 * The conversation a request's body names. For Anthropic Messages the `metadata.user_id` in which Claude Code names its
 * session, as the pinned engine reads it (its providers/command-code-session.ts); in the other APIs `metadata` is the
 * app's own. There it is the prompt cache key, which most apps keep for a conversation. The engine alone would not take
 * it for one, since it cannot tell a key that many conversations share: an app that uses one key, or one user id, for
 * all of a person's chats gives them one session, but never one of another person or app.
 */
function bodyConversation(path: string, body: Readonly<Record<string, unknown>>): string | undefined {
  if (path.startsWith("/messages")) {
    const userId = (body.metadata as { user_id?: unknown } | null | undefined)?.user_id;
    return typeof userId === "string" && userId.trim() ? "conversation-user:" + claudeSession(userId) : undefined;
  }
  const key = body.prompt_cache_key;
  return typeof key === "string" && key.trim() ? "conversation-key:" + key : undefined;
}

/** Claude Code may add a token of each turn (`tk`) to the JSON of its `user_id`; the rest names the session. */
function claudeSession(userId: string): string {
  if (!userId.trimStart().startsWith("{")) return userId;
  try {
    const { tk: _turn, ...session } = JSON.parse(userId) as Record<string, unknown>;
    return Object.keys(session).length ? JSON.stringify(session) : userId;
  } catch { return userId; }
}

/** Continuation handles remain usable after key rotation, within one instance. */
export class ContinuationScope {
  constructor(private secret: string, private owner: string, private instance: string) {
    if (!secret || !owner || !instance) throw new Error("Continuation scope requires identity and a secret");
  }

  private sign(value: string) {
    return createHmac("sha256", this.secret).update(JSON.stringify([
      "pointer.response", this.owner, this.instance, value,
    ])).digest("base64url");
  }

  encode(value: string): string {
    const encoded = Buffer.from(value).toString("base64url");
    return `resp_ptr_${encoded}.${this.sign(encoded)}`;
  }

  decode(value: unknown): string {
    if (typeof value !== "string" || value.length > 4096) throw new Error("Invalid continuation handle");
    const match = /^resp_ptr_([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(value);
    if (!match || !timingSafeEqual(Buffer.from(match[2]!), Buffer.from(this.sign(match[1]!))))
      throw new Error("Invalid continuation handle");
    return Buffer.from(match[1]!, "base64url").toString("utf8");
  }

  project(value: Record<string, unknown>): Record<string, unknown> {
    const result = { ...value };
    if (value.object === "response" && typeof value.id === "string") result.id = this.encode(value.id);
    if (typeof value.response_id === "string") result.response_id = this.encode(value.response_id);
    if (typeof value.previous_response_id === "string") result.previous_response_id = this.encode(value.previous_response_id);
    if (value.response && typeof value.response === "object" && !Array.isArray(value.response))
      result.response = this.project(value.response as Record<string, unknown>);
    return result;
  }

  cacheKey(value: string): string { return this.sign("cache:" + value); }

  /** A video job handle for this instance only; another app's key cannot read the job. */
  encodeVideo(value: string): string {
    const encoded = Buffer.from(value).toString("base64url");
    return `video_ptr_${encoded}.${this.sign("video:" + encoded)}`;
  }

  decodeVideo(value: unknown): string {
    if (typeof value !== "string" || value.length > 16384) throw new Error("Invalid video handle");
    const match = /^video_ptr_([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(value);
    if (!match || !timingSafeEqual(Buffer.from(match[2]!), Buffer.from(this.sign("video:" + match[1]!))))
      throw new Error("Invalid video handle");
    return Buffer.from(match[1]!, "base64url").toString("utf8");
  }

  /**
   * Forward only protocol metadata and a private instance-scoped conversation: the one a header names, else the one
   * the body names. A request that names none goes without: the engine then gives it an identity of its own, which
   * all the requests it makes for this turn share, and what it knows about the turn itself still counts.
   */
  requestHeaders(source: Headers, path = "", body: Readonly<Record<string, unknown>> = {}): Headers {
    const headers = new Headers();
    for (const name of ["content-type", "accept", "anthropic-version", "anthropic-beta"])
      if (source.has(name)) headers.set(name, source.get(name)!);
    const conversation = ["x-opencode-session", "session_id", "session-id", "thread-id", "x-claude-code-session-id", "x-session-id"]
      .map(name => source.get(name))
      .find(value => value && /^[A-Za-z0-9_.:-]{1,300}$/.test(value));
    const named = conversation ? "conversation:" + conversation : bodyConversation(path, body);
    if (named) {
      const identity = "ptr_session_" + this.sign(named);
      headers.set("x-opencode-session", identity);
      headers.set("session_id", identity);
    }
    // The engine refuses a forced tool choice on Claude models that don't take one, except from OpenCode 1, which
    // forces a tool on every structured step and doesn't try again after a refusal. Only the fact that it is
    // OpenCode 1 goes on, never the caller's own User-Agent.
    if (OPENCODE_1.test(source.get("user-agent") ?? "")) headers.set("user-agent", "opencode/1");
    return headers;
  }
}
