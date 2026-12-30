import { EngineCapacityError } from "@pointer/engine";
import { allowLongLivedStream } from "../http-runtime";
import { enginePool, initialEngineConfig } from "../services/engine";
import { keyStateOf } from "../services/key-answer";
import { noteKeyState } from "../services/key-state";
import { providerMessage } from "../services/relay-answer";
import { amount, madeSeconds } from "../services/usage-amount";
import { recordUsage } from "../services/usage-telemetry";
import { relayFail, type ChosenModel, type RelayContext } from "./relay-core";

/**
 * Video through a person's engine: custom endpoints whose connection says they answer OpenAI's video route.
 * The caller has checked the key and the model; the engine does the provider work and names the jobs.
 */

/** A name the engine gave a job. */
export const ENGINE_VIDEO = /^video_ocx_[A-Za-z0-9_-]{1,8192}$/;

function engineFailure(c: RelayContext, error: unknown) {
  return error instanceof EngineCapacityError ? relayFail(c, 503, "inference_unavailable", "Inference capacity is busy; retry shortly")
    : relayFail(c, 502, "inference_unavailable", "The inference connection failed");
}

/** Engine response headers a client may see. */
export function engineHeaders(response: Response): Headers {
  const headers = new Headers();
  for (const name of ["content-type", "content-length", "retry-after", "x-opencodex-request-id"])
    if (response.headers.has(name)) headers.set(name, response.headers.get(name)!);
  return headers;
}

/** Start a video, of `seconds` when the caller said; the engine's own job is `project`ed for the caller, a refusal goes on as it is. */
export async function engineVideoCreate(c: RelayContext, target: ChosenModel, body: { json: Record<string, unknown> } | { form: FormData },
  seconds: number | undefined, project: (job: Record<string, unknown>) => Response): Promise<Response> {
  allowLongLivedStream(c.env, c.req.raw, true);
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  // A video job names its connection first.
  const model = `${target.connectionName}/${target.model}`;
  const user = (value: unknown) => typeof value === "string" ? target.scope.cacheKey(value) : value;
  let sent: BodyInit;
  if ("json" in body) sent = JSON.stringify({ ...body.json, model, ...("user" in body.json ? { user: user(body.json.user) } : {}) });
  else {
    body.form.set("model", model);
    if (body.form.has("user")) body.form.set("user", String(user(body.form.get("user"))));
    sent = body.form;
  }
  try {
    const response = await enginePool.run(c.get("apiKey").userId, initialEngineConfig, engine => engine.inference("/v1/videos", {
      method: "POST", signal: c.req.raw.signal, body: sent,
      // A form sets its own multipart boundary.
      ...("json" in body ? { headers: { "content-type": "application/json" } } : {}),
    }));
    const ttfb = elapsed();
    const bytes = await response.arrayBuffer();
    let job: unknown;
    try { job = JSON.parse(new TextDecoder().decode(bytes)); } catch { /* handed on as it is */ }
    recordUsage(target.usage, 0, 0, response.status, elapsed(), ttfb, target.usage.source,
      response.ok ? { outcome: "success", quantity: madeSeconds(job) ?? amount(seconds) } : { outcome: "upstream_error" });
    const error = job && typeof job === "object" ? (job as { error?: { code?: unknown } }).error : undefined;
    noteKeyState(c.get("apiKey").userId, target.connectionName, keyStateOf(response.status, { code: typeof error?.code === "string" ? error.code : null, message: providerMessage(job) }));
    if (response.ok && job && typeof job === "object" && typeof (job as { id?: unknown }).id === "string") return project(job as Record<string, unknown>);
    return new Response(bytes, { status: response.status, headers: engineHeaders(response) });
  } catch (error) {
    recordUsage(target.usage, 0, 0, error instanceof EngineCapacityError ? 503 : 502, elapsed(), null, target.usage.source, { outcome: "upstream_error" });
    return engineFailure(c, error);
  }
}

/** The engine's answer about a job it named, or its file. */
export async function engineVideoRead(c: RelayContext, job: string, content: string | undefined): Promise<Response> {
  try {
    return await enginePool.run(c.get("apiKey").userId, initialEngineConfig, engine =>
      engine.inference(`/v1/videos/${job}${content ?? ""}`, { method: "GET", signal: c.req.raw.signal }));
  } catch (error) { return engineFailure(c, error); }
}
