import { and, eq } from "drizzle-orm";
import { createStandaloneApp } from "../app";
import { db, schema } from "../db";
import { signJwt } from "../middleware/auth";
import type { ModelKind } from "../services/model-kind";

/** What the relay's real-engine tests share: a stand-in provider with models of every kind, and people with keys. */

if (process.env.POINTER_ENGINE_POSTGRES_TEST === "1" && !new URL(process.env.DATABASE_URL!).pathname.endsWith("/pointer_engine_test"))
  throw new Error("Engine PostgreSQL acceptance requires its disposable test database");

export type Call = { method: string; path: string; search: string; headers: Headers; json?: any; form?: FormData };
type Answer = (call: Call) => Response | Promise<Response> | undefined;

const WORDS: Record<ModelKind, string> = { chat: "chat", image: "image", speech: "transcript", video: "video", tts: "tts", embedding: "embeddings",
  rerank: "rerank", decision: "decisions" };

/** A server that lists `models` with what each does (`both`: one that chats and draws), and answers everything else as `answer` says (404 without). */
export function standInProvider(models: Record<string, ModelKind | "both">, answer: Answer) {
  const calls: Call[] = [];
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 60, async fetch(request) {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/v1/models") return Response.json({ data: Object.entries(models).map(([id, kind]) => ({ id, object: "model", ...(kind === "both" ? { output_modalities: ["image", "text"] } : {}) })) });
    if (url.pathname === "/v1/models/capabilities")
      return Response.json({ data: Object.entries(models).flatMap(([id, kind]) => kind === "both" ? [] : [{ id, capabilities: [WORDS[kind]] }]) });
    const type = request.headers.get("content-type") ?? "";
    const call: Call = { method: request.method, path: url.pathname, search: url.search, headers: request.headers,
      ...(type.includes("json") ? { json: await request.json() } : type.startsWith("multipart/") ? { form: await request.formData() as FormData } : {}) };
    if (request.method === "GET" && url.pathname === "/v1/model/info") return new Response("", { status: 404 });
    calls.push(call);
    return await answer(call) ?? new Response("not served", { status: 404 });
  } });
  return { calls, origin: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

type Json = Promise<any>;

/** A person with one connection to `origin`, a group with all its models in the order given, and an app's key. */
export async function relayPerson(name: string, origin: string, options: { group?: readonly string[]; key?: string } = {}) {
  const app = createStandaloneApp();
  const owner = `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  await db.insert(schema.users).values({ id: owner, kind: "local", email: `${owner}@example.test`, name: "Relay fixture",
    passwordHash: "fixture-not-used-for-login", role: "user" });
  const token = await signJwt({ id: owner, email: `${owner}@example.test`, name: "Relay fixture", role: "user" });
  const request = (path: string, credential: string, method = "GET", body?: object, headers: Record<string, string> = {}) => app.request(path, { method,
    headers: { ...headers, authorization: `Bearer ${credential}`, ...(body && !(body instanceof FormData) ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}) });
  /** The signed-in person's own API. */
  const own = async (path: string, method = "GET", body?: object, status?: number): Json => {
    const response = await request(path, token, method, body);
    const value = await response.json();
    if (status ? response.status !== status : !response.ok) throw new Error(`${method} ${path}: ${response.status} ${JSON.stringify(value)}`);
    return value;
  };
  await own("/api/connections/providers", "POST", { name: "studio", setDefault: true,
    provider: { adapter: "openai-chat", baseUrl: `${origin}/v1`, apiKey: options.key ?? "fixture-key", allowPrivateNetwork: true } });
  await own("/api/connections/sync", "POST", { reference: false });
  const [account] = await db.select().from(schema.providerAccounts)
    .where(and(eq(schema.providerAccounts.userId, owner), eq(schema.providerAccounts.engineProvider, "studio")));
  const models = async () => new Map((await db.select().from(schema.providerModels).where(eq(schema.providerModels.providerId, account!.providerId)))
    .map(row => [row.providerModelId, row]));
  const group = await own("/api/groups", "POST", { name: "Everyday" });
  const add = async (id: string, extra: object = {}, status = 201) => {
    const model = (await models()).get(id);
    if (!model) throw new Error(`${id} is not listed`);
    return own(`/api/groups/${group.id}/entries`, "POST",
      { catalogEntityId: model.catalogEntityId, providerModelKey: model.id, providerAccountId: account!.id, ...extra }, status);
  };
  for (const id of options.group ?? [...(await models()).keys()]) await add(id);
  const instance = await own("/api/instances", "POST", { name: "Notes", modelGroupId: group.id });
  const key = (await own("/api/keys", "POST", { instanceId: instance.id })).key as string;
  return {
    owner, own, add, models, account: account!, instance, key,
    group: () => own(`/api/groups/${group.id}`), groupId: group.id as string,
    /** An app's request with its key. */
    ask: (path: string, body?: object, method = body ? "POST" : "GET") => request(path, key, method, body),
    /** A GET with headers of its own, or another app's key. */
    app: (path: string, headers: Record<string, string>, credential = key) => request(path, credential, "GET", undefined, headers),
  };
}
