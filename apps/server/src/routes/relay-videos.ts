import { Hono } from "hono";
import { nanoid } from "nanoid";
import { allowLongLivedStream } from "../http-runtime";
import { apiKeyMiddleware } from "../middleware/api-key";
import { EndpointRefusedError } from "../services/endpoint-fetch";
import type { ContinuationScope } from "../services/engine-continuation";
import { ownFile } from "../services/image-requests";
import { connectionVendor } from "../services/provider-vendor";
import { isRelayRefusal, publicFile, relayConnection, relayFetch, relayUrl, RelayTimeoutError, type RelayConnection } from "../services/relay";
import { parseJson, readAnswer, relayFailure, UnreadableAnswerError } from "../services/relay-answer";
import { amount, answerCost, madeSeconds } from "../services/usage-amount";
import { recordUsage, settleUsage } from "../services/usage-telemetry";
import { forgetVideoJob, MAX_APP_JOBS, readVideoJob, startVideoJob, waitingVideoJobs, type StoredVideoJob } from "../services/video-jobs";
import {
  formVideoJob, jsonVideoJob, localVideo, openAiVideo, openRouterVideo, videoAnswer, videoState, VideoRequestError, xaiJob, xaiVideo, type VideoJob, type VideoStyle, type VideoView,
} from "../services/video-requests";
import type { InferenceEnv } from "./inference";
import { ENGINE_VIDEO, engineHeaders, engineVideoCreate, engineVideoRead } from "./media";
import { chosenModel, MiB, readJsonBody, relayAnswer, relayFail, relayForm, relayJson, relayLimit, relayScope, type RelayContext, type RelayTarget } from "./relay-core";

/**
 * Video jobs of any provider under one address: start one, ask how it goes, read the file. The id a caller gets is
 * signed for its app and says where the job is, so it is good for as long as the job is, also after a restart.
 */
const app = new Hono<InferenceEnv>();

export const VIDEO_BODY_LIMIT = 64 * MiB;

/** What an id stands for: a job at a provider, or one Pointer keeps itself. Older ids name a job of the engine. */
type Handle =
  | { at: "provider"; connection: string; job: string; model: string; style: VideoStyle; created: number; poll?: string; usage?: string }
  | { at: "here"; job: string }
  | { at: "engine"; job: string; model?: string; style?: VideoStyle; created?: number };

const encode = (scope: ContinuationScope, handle: Handle) => scope.encodeVideo(JSON.stringify(handle));
function decode(scope: ContinuationScope, id: string | undefined): Handle | undefined {
  try {
    const value = scope.decodeVideo(id);
    return value.startsWith("{") ? JSON.parse(value) as Handle : ENGINE_VIDEO.test(value) ? { at: "engine", job: value } : undefined;
  } catch { return undefined; }
}

/** The address of a job as this caller reached Pointer. */
function jobAddress(c: RelayContext, id: string): string {
  const url = new URL(c.req.url);
  if (c.req.header("x-forwarded-proto")?.split(",")[0]?.trim() === "https") url.protocol = "https:";
  return `${url.origin}/v1/videos/${id}`;
}
const view = (c: RelayContext, id: string, style: VideoStyle, model: string, createdAt: number): VideoView => ({ id, address: jobAddress(c, id), style, model, createdAt });
const now = () => Math.floor(Date.now() / 1000);
const notFound = (c: RelayContext) => relayFail(c, 404, "video_not_found", "No video job with that id for this key");

const storedAnswer = (c: RelayContext, id: string, job: StoredVideoJob) => {
  const seconds = (date: Date | null) => date ? Math.floor(date.getTime() / 1000) : undefined;
  return videoAnswer({ status: job.state, error: job.error ?? undefined, seconds: job.seconds, size: job.size, completed_at: job.state === "completed" ? seconds(job.finishedAt) : undefined },
    view(c, id, job.style, job.model, seconds(job.createdAt)!));
};

/** OpenRouter's libraries take only 202 for an accepted job. */
const started = (style: VideoStyle) => style === "openrouter" ? 202 : 200;

/** How long to wait for a server's refusal of a request before the job counts as taken. */
const REFUSAL_MS = 1500;

/** A server without jobs: the job is Pointer's. */
async function createHere(c: RelayContext, target: RelayTarget, job: VideoJob): Promise<Response> {
  const { userId, instanceId } = c.get("apiKey");
  if (waitingVideoJobs(instanceId) >= MAX_APP_JOBS)
    return relayFail(c, 429, "too_many_videos", `This app already has ${MAX_APP_JOBS} videos waiting; ask again when one is finished`);
  let sent: Record<string, unknown>;
  try { sent = localVideo(job, target.model); } catch (error) {
    if (error instanceof VideoRequestError) return relayFail(c, 400, "invalid_request", error.message);
    throw error;
  }
  if (typeof sent.user === "string") sent.user = target.scope.cacheKey(sent.user);
  const { job: stored, refused } = await startVideoJob({ userId, instanceId, connection: target.connection.name, model: target.asked, style: job.style,
    seconds: sent.seconds as string | undefined, size: sent.size as string | undefined, body: sent },
  ({ ok, refused, status, latencyMs }) => recordUsage(target.usage, 0, 0, status, latencyMs, null, target.usage.source,
    ok ? { outcome: "success", quantity: amount(sent.seconds) } : { outcome: "upstream_error", mayHaveCost: !refused }));
  const refusal = await Promise.race([refused, new Promise<undefined>(resolve => setTimeout(resolve, REFUSAL_MS))]);
  if (refusal) {
    await forgetVideoJob(stored.id);
    const failure = relayFailure(refusal.status, refusal.body, target.asked, "video");
    return relayFail(c, failure.status, failure.code, failure.message);
  }
  const id = encode(target.scope, { at: "here", job: stored.id });
  return c.json(storedAnswer(c, id, await readVideoJob(stored.id, userId, instanceId) ?? stored), started(job.style));
}

async function create(c: RelayContext): Promise<Response> {
  let job: VideoJob;
  if (/^multipart\/form-data\b/i.test(c.req.header("content-type") ?? "")) {
    let form: FormData;
    try { form = await c.req.formData(); } catch { return relayFail(c, 400, "invalid_request", "The multipart body could not be read"); }
    job = await formVideoJob(form);
  } else {
    const body = await readJsonBody(c);
    if (body instanceof Response) return body;
    job = jsonVideoJob(body);
  }
  const chosen = await chosenModel(c, job.model, "video");
  if (chosen instanceof Response) return chosen;
  const { connectionName, ...rest } = chosen;
  const connection = await relayConnection(c.get("apiKey").userId, connectionName);
  const vendor = isRelayRefusal(connection) ? undefined : connectionVendor(connection);
  const answer = (handle: Handle, upstream: Record<string, unknown>) =>
    videoAnswer(upstream, view(c, encode(chosen.scope, handle), job.style, chosen.asked, now()));
  if (connection.engineVideo && vendor !== "openrouter" && vendor !== "xai")
    return engineVideoCreate(c, chosen, openAiVideo(job, chosen.model), job.seconds, upstream =>
      c.json(answer({ at: "engine", job: upstream.id as string, model: chosen.asked, style: job.style, created: now() }, upstream), started(job.style)));
  if (isRelayRefusal(connection)) return relayFail(c, connection.status, connection.code, connection.message);

  const target: RelayTarget = { ...rest, connection };
  const openRouter = vendor === "openrouter";
  let previous: string | undefined;
  if (openRouter && job.previous) {
    const earlier = decode(chosen.scope, job.previous);
    if (earlier?.at !== "provider" || earlier.connection !== connectionName) throw new VideoRequestError("previous_job_id is no video of this app at this provider");
    previous = earlier.job;
  }
  // What a video cost is said when it is done, so its id leads back to the record.
  const usageId = nanoid();
  const quantity = (answer?: unknown) => madeSeconds(answer) ?? amount(job.seconds);
  const project = (value: unknown) => {
    const upstream = vendor === "xai" ? { id: (value as Record<string, unknown> | null)?.request_id } : value as Record<string, unknown> | null;
    if (typeof upstream?.id !== "string" || !upstream.id || upstream.id.length > 2048) throw new UnreadableAnswerError();
    return answer({ at: "provider", connection: connectionName, job: upstream.id, model: chosen.asked, style: job.style, created: now(), usage: usageId,
      ...(openRouter ? { poll: regionalAddress(upstream.polling_url, upstream.id) } : {}) }, upstream);
  };
  if (openRouter) return accepted(await relayAnswer(c, target, "/videos", relayJson(target, openRouterVideo(job, target.model, previous)), { project, quantity, usageId }), job.style);
  if (vendor === "xai") return accepted(await relayAnswer(c, target, "/videos/generations", relayJson(target, xaiVideo(job, target.model)), { project, quantity, usageId }), job.style);
  // LocalAI has no such route; what it does take is asked instead. A request only that one can take goes there at once.
  let sent: ReturnType<typeof openAiVideo>;
  try { sent = openAiVideo(job, target.model); } catch (error) {
    if (error instanceof VideoRequestError && connection.app) return createHere(c, target, job);
    throw error;
  }
  return accepted(await relayAnswer(c, target, "/videos", "json" in sent ? relayJson(target, sent.json) : await relayForm(target, sent.form),
    { project, quantity, usageId, unserved: () => createHere(c, target, job) }), job.style);
}

const accepted = (response: Response, style: VideoStyle) => response.status === 200 && started(style) !== 200
  ? new Response(response.body, { status: started(style), headers: response.headers }) : response;

// ── Reading a job ────────────────────────────────────────────

const OPENROUTER_HOST = /^(?:[a-z0-9-]+\.)*openrouter\.ai$/;

/** OpenRouter may keep a job at one of its regions, whose address it gives; nobody else's address gets the key. */
export function regionalAddress(poll: unknown, job: string): string | undefined {
  if (typeof poll !== "string") return undefined;
  let url: URL;
  try { url = new URL(poll); } catch { return undefined; }
  if (url.protocol !== "https:" || url.port || url.username || !OPENROUTER_HOST.test(url.hostname) || url.hostname === "openrouter.ai") return undefined;
  return url.pathname.endsWith(`/videos/${encodeURIComponent(job)}`) ? url.origin + url.pathname : undefined;
}

/** Headers of a file, so that a player can ask for a part of it. */
function fileAnswer(response: Response): Response {
  const headers = new Headers();
  for (const name of ["content-type", "content-length", "content-range", "accept-ranges", "etag", "last-modified"])
    if (response.headers.has(name)) headers.set(name, response.headers.get(name)!);
  if (!/^(?:video|image|audio)\//i.test(headers.get("content-type") ?? "")) headers.set("content-type", "video/mp4");
  return new Response(response.body, { status: response.status, headers });
}

/** A file of a finished video: with the connection's key at the provider's own address, without any elsewhere. */
async function fetchFile(connection: RelayConnection, file: string, c: RelayContext): Promise<Response> {
  const range = c.req.header("range");
  const part: Record<string, string> = range && /^bytes=[\d,\s-]{1,100}$/.test(range) ? { range } : {};
  const own = await ownFile(file, connection) ?? (connectionVendor(connection) === "openrouter" && URL.canParse(file) && OPENROUTER_HOST.test(new URL(file).hostname) && new URL(file).protocol === "https:" ? file : undefined);
  if (own) return relayFetch(connection, own, { method: "GET", headers: part, signal: c.req.raw.signal });
  return publicFile(file, part, c.req.raw.signal);
}

const read = (content: boolean) => async (c: RelayContext): Promise<Response> => {
  const scope = relayScope(c);
  if (scope instanceof Response) return scope;
  const id = c.req.param("id")!;
  const handle = decode(scope, id);
  if (!handle) return notFound(c);
  const variant = c.req.query("variant");
  if (content && variant !== undefined && !["video", "thumbnail", "spritesheet"].includes(variant))
    return relayFail(c, 400, "invalid_request", "variant must be video, thumbnail or spritesheet");
  const index = Number(c.req.query("index") ?? 0);
  if (!Number.isSafeInteger(index) || index < 0) return relayFail(c, 400, "invalid_request", "index must be a whole number");
  // A video file can take longer to stream than the idle timeout allows.
  if (content) allowLongLivedStream(c.env, c.req.raw, true);
  const { userId, instanceId } = c.get("apiKey");

  if (handle.at === "engine") {
    const response = await engineVideoRead(c, handle.job, content ? `/content${variant ? `?variant=${variant}` : ""}` : undefined);
    if (content || !response.ok) return new Response(response.body, { status: response.status, headers: engineHeaders(response) });
    const job = await response.json() as Record<string, unknown>;
    return c.json(videoAnswer(job, view(c, id, handle.style ?? "openai", handle.model ?? String(job.model ?? ""), handle.created ?? now())));
  }
  const stored = handle.at === "here" ? await readVideoJob(handle.job, userId, instanceId) : undefined;
  if (handle.at === "here" && !stored) return notFound(c);
  if (stored && !content) return c.json(storedAnswer(c, id, stored));
  const notReady = (state: string, why?: unknown) => state === "failed"
    ? relayFail(c, 404, "video_failed", typeof why === "string" ? why : "The video could not be made")
    : relayFail(c, 404, "video_not_ready", "The video is not finished yet; ask for its status first");
  if (stored && stored.state !== "completed") return notReady(stored.state, stored.error);

  const connection = await relayConnection(userId, stored?.connection ?? (handle as { connection: string }).connection);
  if (isRelayRefusal(connection)) return relayFail(c, connection.status, connection.code, connection.message);
  const vendor = connectionVendor(connection);
  const model = stored?.model ?? (handle as { model: string }).model;
  try {
    let response: Response;
    if (stored) {
      if (variant && variant !== "video") return relayFail(c, 404, "video_not_found", `This provider makes no ${variant}`);
      response = await fetchFile(connection, stored.file!, c);
    } else if (handle.at === "provider") {
      const at = (handle.poll && vendor === "openrouter" ? handle.poll : undefined) ?? relayUrl(connection.baseUrl, `/videos/${encodeURIComponent(handle.job)}`);
      if (content && vendor !== "openrouter" && vendor !== "xai") {
        response = await relayFetch(connection, `${at}/content${variant ? `?variant=${variant}` : ""}`, { method: "GET", signal: c.req.raw.signal,
          ...(c.req.header("range") ? { headers: { range: c.req.header("range")! } } : {}) });
      } else {
        response = await relayFetch(connection, at, { method: "GET", signal: c.req.raw.signal, headerTimeoutMs: 60_000 });
        if (response.ok) {
          const told = parseJson(await readAnswer(response, 4 * MiB, 60_000));
          if (!told || typeof told !== "object" || Array.isArray(told)) throw new UnreadableAnswerError();
          const job = vendor === "xai" ? xaiJob(told as Record<string, unknown>) : told;
          const state = videoState((job as { status?: unknown }).status);
          if (handle.usage && (state === "completed" || state === "failed"))
            settleUsage(handle.usage, { userId, instanceId }, { cost: answerCost(job, vendor), quantity: state === "completed" ? madeSeconds(job) : 0 });
          const answer = videoAnswer(job as Record<string, unknown>, view(c, id, handle.style, handle.model, handle.created));
          if (!content) return c.json(answer);
          if (variant && variant !== "video") return relayFail(c, 404, "video_not_found", `This provider makes no ${variant}`);
          if (state !== "completed") return notReady(state, typeof answer.error === "string" ? answer.error : (answer.error as { message?: string } | null)?.message);
          const files = (job as { unsigned_urls?: unknown }).unsigned_urls;
          const file = Array.isArray(files) ? files[index] : undefined;
          if (Array.isArray(files) && files.length && typeof file !== "string") return relayFail(c, 404, "video_not_found", `This job has no video ${index}`);
          // Without an address of its own the file is at the job's.
          response = await fetchFile(connection, typeof file === "string" ? new URL(file, at).toString() : `${at}/content?index=${index}`, c);
        }
      }
    } else return notFound(c);
    if (response.ok) return fileAnswer(response);
    if (response.status === 416) {
      await response.body?.cancel().catch(() => {});
      const length = response.headers.get("content-range");
      return new Response(null, { status: 416, headers: length ? { "content-range": length } : {} });
    }
    const failure = relayFailure(response.status, parseJson(await readAnswer(response, MiB).catch(() => new Uint8Array())), model, "video");
    if (failure.status === 404) return relayFail(c, 404, "video_not_found", content ? "The provider no longer has this video" : "The provider no longer knows this job");
    return relayFail(c, failure.status, failure.code, failure.message);
  } catch (error) {
    if (c.req.raw.signal.aborted) return relayFail(c, 499, "client_closed_request", "The request was cancelled");
    if (error instanceof RelayTimeoutError) return relayFail(c, 504, "provider_timeout", "The provider did not answer in time");
    if (error instanceof EndpointRefusedError) return relayFail(c, 502, "provider_address_refused", "The provider's address is not one this connection may reach");
    return relayFail(c, 502, "inference_unavailable", error instanceof UnreadableAnswerError ? error.message : "The provider could not be reached");
  }
};

// Each route checks the key itself, once (see routes/inference.ts).
app.post("/videos", apiKeyMiddleware, relayLimit(VIDEO_BODY_LIMIT), async c => {
  try { return await create(c); } catch (error) {
    if (error instanceof VideoRequestError) return relayFail(c, 400, "invalid_request", error.message);
    throw error;
  }
});
app.get("/videos/:id", apiKeyMiddleware, read(false));
app.get("/videos/:id/content", apiKeyMiddleware, read(true));

export default app;
