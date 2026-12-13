import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { and, eq, exists, inArray } from "drizzle-orm";
import { EngineCapacityError } from "@pointer/engine";
import { db, schema } from "../db";
import { allowLongLivedStream } from "../http-runtime";
import { apiKeyMiddleware } from "../middleware/api-key";
import { resolveModel } from "../services/model-resolution";
import { enginePool, initialEngineConfig } from "../services/engine";
import { ContinuationScope } from "../services/engine-continuation";
import { recordUsage } from "../services/usage-telemetry";
import { MEDIA_KIND_ROUTES, TTS_UNSERVED, type ModelKind, type ServedMediaKind } from "../services/model-kind";
import { authorizedTargets, type InferenceEnv } from "./inference";

/**
 * Image, transcription and video routes. Each takes the same API key and group
 * checks as the chat routes, and only a model of its own kind from the key's
 * group; the private engine does the provider work.
 */
const app = new Hono<InferenceEnv>();

const MiB = 1024 * 1024;
/**
 * Request body limits. Transcription matches the engine's own (32 MiB body, a
 * 25 MB file). Images and video jobs stay well under the engine's 256 MiB
 * default: Pointer reads the body to check the model before anything is paid for.
 */
export const MEDIA_BODY_LIMITS = { image: 64 * MiB, speech: 32 * MiB, video: 64 * MiB } as const;
export const AUDIO_FILE_MAX_BYTES = 25_000_000;
/**
 * The engine sends image and transcription jobs only through a ChatGPT sign-in or an OpenAI API key, and uses the
 * key only while its ChatGPT connection is off. Pointer does not offer the ChatGPT sign-in: while the owner's OpenAI
 * API key is usable, the catalog sync makes it the engine's default and turns ChatGPT off, so these jobs go
 * through the key. A request cannot name the connection.
 */
export const OPENAI_MEDIA_CONNECTIONS = ["openai-apikey"] as const;
const connectionNames: Record<string, string> = { "openai-apikey": "the OpenAI API key" };

/**
 * The connection the engine will use for an image or transcription job, from the owner's usable connections
 * (active ones the catalog sync gave models). The request goes ahead only when the key's group offers the model
 * through it, so a job is never billed to a connection the group did not choose.
 */
export function engineMediaConnection(usableConnections: readonly string[]): string | undefined {
  return OPENAI_MEDIA_CONNECTIONS.find(name => usableConnections.includes(name));
}

type MediaKind = ServedMediaKind;
type MediaStatus = 400 | 403 | 404 | 413 | 502 | 503;
type Scope = ContinuationScope;
type MediaContext = Context<InferenceEnv>;

const fail = (c: MediaContext, status: MediaStatus, code: string, message: string) =>
  c.json({ error: { type: "invalid_request_error", code, message } }, status);

const kindNames: Record<ServedMediaKind | "chat", string> = { chat: "a chat model", image: "an image model", speech: "a speech model", video: "a video model" };

/** Why `model` (of `kind`) cannot be used on the route for `wanted`, naming the route that serves it. */
export function mediaRouteRefusal(model: string, kind: ModelKind, wanted: MediaKind): string | undefined {
  if (kind === wanted) return undefined;
  if (kind === "tts") return `${model} ${TTS_UNSERVED}`;
  const route = kind === "chat" ? "/v1/chat/completions or /v1/responses" : MEDIA_KIND_ROUTES[kind];
  return `${model} is ${kindNames[kind]}; use ${route}`;
}

type ParsedBody =
  | { type: "json"; body: Record<string, unknown>; model: string }
  | { type: "form"; form: FormData; model: string };

async function readBody(c: MediaContext, kind: MediaKind): Promise<ParsedBody | Response> {
  const contentType = c.req.header("content-type") ?? "";
  const multipart = /^multipart\/form-data\b/i.test(contentType);
  if (kind === "speech" && !multipart) return fail(c, 400, "invalid_request", "Expected multipart/form-data with file and model");
  if (multipart && kind === "image") return fail(c, 400, "invalid_request", "Image requests are JSON with a model and a prompt");
  if (multipart) {
    let form: FormData;
    try { form = await c.req.formData(); }
    catch { return fail(c, 400, "invalid_request", "The multipart body could not be read"); }
    const model = form.get("model");
    if (typeof model !== "string" || !model.trim()) return fail(c, 400, "invalid_request", "A model is required");
    const file = form.get("file");
    if (kind === "speech" && (!(file instanceof File) || file.size > AUDIO_FILE_MAX_BYTES))
      return fail(c, file instanceof File ? 413 : 400, "invalid_request", `An audio file of at most ${AUDIO_FILE_MAX_BYTES / 1_000_000} MB is required`);
    return { type: "form", form, model };
  }
  let body: unknown;
  try { body = await c.req.json(); }
  catch { return fail(c, 400, "invalid_request", "A JSON object with a model is required"); }
  if (!body || typeof body !== "object" || Array.isArray(body) || typeof (body as { model?: unknown }).model !== "string" || !(body as { model: string }).model.trim())
    return fail(c, 400, "invalid_request", "A JSON object with a model is required");
  return { type: "json", body: body as Record<string, unknown>, model: (body as { model: string }).model };
}

/** The body for the engine: the upstream model, and the caller's `user` scoped to this instance as on chat routes. */
function withModel(parsed: ParsedBody, model: string, scope: Scope): BodyInit {
  if (parsed.type === "json") {
    const body: Record<string, unknown> = { ...parsed.body, model };
    if (typeof body.user === "string") body.user = scope.cacheKey(body.user);
    return JSON.stringify(body);
  }
  const form = new FormData();
  for (const [name, value] of parsed.form.entries())
    if (name !== "model") form.append(name, name === "user" && typeof value === "string" ? scope.cacheKey(value) : value);
  form.set("model", model);
  return form;
}

function usageTokens(value: unknown): { input: number; output: number } {
  const usage = value && typeof value === "object" ? (value as { usage?: unknown }).usage : undefined;
  const count = (field: string) => {
    const raw = usage && typeof usage === "object" ? (usage as Record<string, unknown>)[field] : undefined;
    return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0 ? raw : 0;
  };
  return { input: count("input_tokens"), output: count("output_tokens") };
}

function scopeFor(c: MediaContext): ContinuationScope | undefined {
  const secret = process.env.ENCRYPTION_SECRET;
  const apiKey = c.get("apiKey");
  return secret ? new ContinuationScope(secret, apiKey.userId, apiKey.instanceId) : undefined;
}

/** Engine response headers a client may see. */
function relayHeaders(response: Response, extra: Record<string, string> = {}): Headers {
  const headers = new Headers(extra);
  for (const name of ["content-type", "content-length", "retry-after", "x-opencodex-request-id"])
    if (response.headers.has(name) && !headers.has(name)) headers.set(name, response.headers.get(name)!);
  return headers;
}

async function relayCreate(c: MediaContext, kind: MediaKind, enginePath: string): Promise<Response> {
  const apiKey = c.get("apiKey");
  const requestId = c.get("gatewayRequestId") ?? crypto.randomUUID();
  const parsed = await readBody(c, kind);
  if (parsed instanceof Response) return parsed;
  const route = await resolveModel(parsed.model, apiKey);
  if (!route?.providerAccountId || !route.engineSelector)
    return fail(c, 404, "model_not_found", "This instance has no connected route for that model");
  const refusal = mediaRouteRefusal(parsed.model, route.kind, kind);
  if (refusal) return fail(c, 400, "model_kind_mismatch", refusal);
  // Routing rules serve chat models only (the group editor refuses others); a rule saved before kinds existed
  // is refused here rather than routed by its first target alone.
  if (route.combo) return fail(c, 400, "model_kind_mismatch", `${parsed.model} is a routing rule; name one ${kind === "speech" ? "speech" : kind} model`);
  const authorized = await authorizedTargets(route, apiKey);
  if (authorized === "connection_unavailable") return fail(c, 403, "connection_unavailable", "The selected connection is unavailable");
  let target = authorized[0];
  if (!target) return fail(c, 404, "model_unavailable", "No authorized connected route can serve this model");
  if (kind !== "video") {
    const job = kind === "image" ? "image" : "transcription";
    // Usable: active, and given models by the catalog sync (which gives them only to a usable connection).
    const usable = await db.select({ name: schema.providerAccounts.engineProvider }).from(schema.providerAccounts).where(and(
      eq(schema.providerAccounts.userId, apiKey.userId), eq(schema.providerAccounts.status, "active"),
      inArray(schema.providerAccounts.engineProvider, [...OPENAI_MEDIA_CONNECTIONS]),
      exists(db.select({ id: schema.providerAccountModels.id }).from(schema.providerAccountModels)
        .where(eq(schema.providerAccountModels.providerAccountId, schema.providerAccounts.id)))));
    const used = engineMediaConnection(usable.map(row => row.name ?? ""));
    const served = authorized.find(candidate => candidate.account.engineProvider === used);
    const Job = `${job[0].toUpperCase()}${job.slice(1)}`;
    if (!used)
      return fail(c, 400, "media_connection_unsupported", `${Job} jobs need an OpenAI API key connection`);
    if (!served)
      return fail(c, 400, "media_connection_unsupported",
        `${Job} jobs go through ${connectionNames[used]}; add ${parsed.model} from that connection to this group`);
    target = served;
  }
  const connection = target.account.engineProvider!;
  const scope = scopeFor(c);
  if (!scope) return fail(c, 503, "configuration_unavailable", "Inference configuration is unavailable");
  // A media job can take minutes before its first byte (the engine allows up to 300 s for images).
  allowLongLivedStream(c.env, c.req.raw, true);
  // Images and transcription name the bare model; a video job names its connection first.
  const engineModel = kind === "video" ? `${connection}/${target.model}` : target.model;
  const usageContext = { requestId, apiKeyId: apiKey.id, userId: apiKey.userId, instanceId: apiKey.instanceId,
    modelId: route.modelId, catalogEntityId: route.catalogEntityId, providerId: route.providerId,
    providerAccountId: target.account.id, source: apiKey.usageSource ?? "proxy" as const };
  const started = performance.now();
  try {
    const response = await enginePool.run(apiKey.userId, initialEngineConfig, engine => engine.inference(enginePath, {
      method: "POST", signal: c.req.raw.signal, body: withModel(parsed, engineModel, scope),
      // A rebuilt form sets its own multipart boundary.
      ...(parsed.type === "json" ? { headers: { "content-type": "application/json" } } : {}),
    }));
    const ttfb = Math.round(performance.now() - started);
    const bytes = await response.arrayBuffer();
    let json: unknown;
    try { json = JSON.parse(new TextDecoder().decode(bytes)); } catch { json = undefined; }
    const tokens = usageTokens(json);
    recordUsage(usageContext, tokens.input, tokens.output, response.status, Math.round(performance.now() - started), ttfb,
      apiKey.usageSource, { outcome: response.ok ? "success" : "upstream_error" });
    if (kind === "video" && response.ok && json && typeof json === "object" && typeof (json as { id?: unknown }).id === "string") {
      const job = { ...(json as Record<string, unknown>), id: scope.encodeVideo((json as { id: string }).id) };
      const headers = relayHeaders(response);
      headers.delete("content-length");
      return new Response(JSON.stringify(job), { status: 200, headers });
    }
    return new Response(bytes, { status: response.status, headers: relayHeaders(response) });
  } catch (error) {
    const status = error instanceof EngineCapacityError ? 503 : 502;
    recordUsage(usageContext, 0, 0, status, Math.round(performance.now() - started), null, apiKey.usageSource, { outcome: "upstream_error" });
    return fail(c, status, "inference_unavailable", error instanceof EngineCapacityError
      ? "Inference capacity is busy; retry shortly" : "The inference connection failed");
  }
}

/** Read a video job, or its content, through the handle this instance was given. */
async function relayVideoRead(c: MediaContext, content: boolean): Promise<Response> {
  const apiKey = c.get("apiKey");
  const scope = scopeFor(c);
  if (!scope) return fail(c, 503, "configuration_unavailable", "Inference configuration is unavailable");
  let handle: string;
  try { handle = scope.decodeVideo(c.req.param("id")); }
  catch { return fail(c, 404, "video_not_found", "No video job with that id for this key"); }
  if (!/^video_ocx_[A-Za-z0-9_-]{1,8192}$/.test(handle)) return fail(c, 404, "video_not_found", "No video job with that id for this key");
  const variant = c.req.query("variant");
  if (content && variant !== undefined && !["video", "thumbnail", "spritesheet"].includes(variant))
    return fail(c, 400, "invalid_request", "variant must be video, thumbnail or spritesheet");
  const path = `/v1/videos/${handle}${content ? "/content" + (variant ? `?variant=${variant}` : "") : ""}`;
  // A video file can take longer to stream than the idle timeout allows.
  if (content) allowLongLivedStream(c.env, c.req.raw, true);
  try {
    const response = await enginePool.run(apiKey.userId, initialEngineConfig, engine =>
      engine.inference(path, { method: "GET", signal: c.req.raw.signal }));
    if (content || !response.ok) return new Response(response.body, { status: response.status, headers: relayHeaders(response) });
    const job = await response.json() as Record<string, unknown>;
    if (typeof job.id === "string") job.id = scope.encodeVideo(job.id);
    return c.json(job, 200);
  } catch (error) {
    const status = error instanceof EngineCapacityError ? 503 : 502;
    return fail(c, status, "inference_unavailable", error instanceof EngineCapacityError
      ? "Inference capacity is busy; retry shortly" : "The inference connection failed");
  }
}

const limit = (kind: MediaKind) => bodyLimit({ maxSize: MEDIA_BODY_LIMITS[kind],
  onError: c => fail(c as MediaContext, 413, "request_too_large", `The request body is larger than ${MEDIA_BODY_LIMITS[kind] / MiB} MiB`) });

// Each route checks the key itself, once (see routes/inference.ts).
app.post("/images/generations", apiKeyMiddleware, limit("image"), c => relayCreate(c, "image", "/v1/images/generations"));
app.post("/images/edits", apiKeyMiddleware, limit("image"), c => relayCreate(c, "image", "/v1/images/edits"));
app.post("/audio/transcriptions", apiKeyMiddleware, limit("speech"), c => relayCreate(c, "speech", "/v1/audio/transcriptions"));
app.post("/videos", apiKeyMiddleware, limit("video"), c => relayCreate(c, "video", "/v1/videos"));
app.get("/videos/:id", apiKeyMiddleware, c => relayVideoRead(c, false));
app.get("/videos/:id/content", apiKeyMiddleware, c => relayVideoRead(c, true));

export default app;
