import { APP_PROVIDER_PREFIX } from "@pointer/contracts/provider-file";
import { getToken, pointerFetch } from "./api";
import { JOB_ORDER, MODEL_KINDS, type ModelKind } from "./model-kind";

export interface TestModelProviderTarget {
  id: string;
  providerId: string;
  providerName: string;
  providerAccountId: string;
  providerAccountNickname: string | null;
  providerIconKey: string;
  rawModelId: string;
  /** What the model can be used for through this connection. */
  kinds: ModelKind[];
  /** Text to speech: the voices the provider lists. */
  voices?: string[];
}

export interface TestModelTarget {
  id: string;
  name: string;
  canonicalModelId: string | null;
  providers: TestModelProviderTarget[];
}

export interface TestModelTargetsResponse {
  models: TestModelTarget[];
  providers: Array<{ id: string; name: string; iconKey: string; modelCount: number }>;
}

export interface TestModelSelection {
  modelId: string;
  targetId: string;
}

export function resolveTestSelection(models: TestModelTarget[], selection: TestModelSelection) {
  const model = models.find((item) => item.id === selection.modelId);
  const target = model?.providers.find((item) => item.id === selection.targetId);
  return model && target ? { model, target } : null;
}

export function defaultTestSelection(models: TestModelTarget[]): TestModelSelection {
  const model = models.find((item) => item.providers.length > 0);
  return model ? { modelId: model.id, targetId: model.providers[0]!.id } : { modelId: "", targetId: "" };
}

export function defaultComparisonSelection(models: TestModelTarget[], primary: TestModelSelection): TestModelSelection {
  const resolved = resolveTestSelection(models, primary);
  const alternateProvider = resolved?.model.providers.find((target) => target.id !== resolved.target.id);
  if (resolved && alternateProvider) return { modelId: resolved.model.id, targetId: alternateProvider.id };

  for (const model of models) {
    const target = model.providers.find((item) => item.id !== primary.targetId || model.id !== primary.modelId);
    if (target) return { modelId: model.id, targetId: target.id };
  }
  return primary;
}

/** The models and connections that can be tried for one type. */
export function targetsOf({ models, providers }: TestModelTargetsResponse, kind: ModelKind): TestModelTargetsResponse {
  const able = models.map(model => ({ ...model, providers: model.providers.filter(target => target.kinds.includes(kind)) }))
    .filter(model => model.providers.length > 0)
    // A model made for the type before one that can also do it.
    .sort((left, right) => Number(right.providers.some(target => target.kinds[0] === kind)) - Number(left.providers.some(target => target.kinds[0] === kind)));
  return { models: able, providers: providers.map(provider => ({ ...provider, modelCount: able.filter(model => model.providers.some(target => target.providerId === provider.id)).length }))
    .filter(provider => provider.modelCount > 0) };
}

export const testableKinds = ({ models }: TestModelTargetsResponse): ModelKind[] =>
  JOB_ORDER.filter(kind => models.some(model => model.providers.some(target => target.kinds.includes(kind))));

/** Whether a target is an app on the box, whose answers cost nothing. */
export const isOwnApp = (target: TestModelProviderTarget) => target.providerName.startsWith(APP_PROVIDER_PREFIX);

// ── Links to a test ──────────────────────────────────────────

/** A type and, when known, a model: by its id, or as one connection names it. One path segment, which every host's router takes. */
export type TestLink = { kind: ModelKind; model?: string; accountId?: string };
export const testPath = ({ kind, model = "", accountId = "" }: TestLink) => `/test-model/${encodeURIComponent([kind, accountId, model].join("~"))}`;
export function readTestPath(segment: string | undefined): TestLink | null {
  let path: string;
  // An address typed by hand may not decode; it then means nothing.
  try { path = decodeURIComponent(segment ?? ""); } catch { return null; }
  const [kind, accountId, ...model] = path.split("~");
  return (MODEL_KINDS as readonly string[]).includes(kind!) ? { kind: kind as ModelKind, model: model.join("~") || undefined, accountId: accountId || undefined } : null;
}
/** The target a link means; the first one without a model, none when the model cannot be tried. */
export function linkedSelection(models: TestModelTarget[], { model: wanted, accountId }: TestLink): TestModelSelection {
  if (!wanted) return defaultTestSelection(models);
  for (const model of models) {
    const target = accountId ? model.providers.find(row => row.providerAccountId === accountId && row.rawModelId === wanted)
      : model.id === wanted || model.canonicalModelId === wanted ? model.providers[0] : undefined;
    if (target) return { modelId: model.id, targetId: target.id };
  }
  return { modelId: "", targetId: "" };
}

// ── Asking ───────────────────────────────────────────────────

/** What is asked of a model of each type but chat, which streams (lib/api.ts). */
export type TestQuestion =
  | { kind: "image"; prompt: string }
  | { kind: "video"; prompt: string }
  | { kind: "tts"; text: string; voice?: string }
  | { kind: "speech"; file: File }
  | { kind: "embedding" | "rerank"; query: string; texts: string[] }
  | { kind: "decision"; text: string; question: string };

export type TestAnswer =
  | { type: "pictures"; pictures: string[] }
  | { type: "sound"; file: Blob }
  | { type: "video"; file: Blob }
  | { type: "text"; text: string }
  | { type: "order"; texts: string[]; results: { index: number; score: number }[]; dimensions?: number }
  | { type: "decision"; probability: number | null };

type VideoState = { id: string; status: "waiting" | "working" | "completed" | "failed"; progress?: number; error?: string };
const VIDEO_POLL_MS = 3_000;
/** A lost answer about a running video is not its end. */
const VIDEO_MISSES = 5;

async function send(path: string, signal: AbortSignal, body?: object | FormData): Promise<Response> {
  const token = getToken();
  const response = await pointerFetch(`/api/test-model${path}`, { method: body ? "POST" : "GET", signal,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body && !(body instanceof FormData) ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}) });
  if (response.ok) return response;
  const payload = await response.json().catch(() => null) as { error?: string | { message?: string } } | null;
  const said = typeof payload?.error === "string" ? payload.error : payload?.error?.message;
  throw Object.assign(new Error(said ?? `Model test failed (${response.status})`), { status: response.status });
}
/** Ask, and ask again while the answer is still worked on: a slow computer may need many minutes. */
async function sendAndWait(signal: AbortSignal, body: object | FormData): Promise<Response> {
  let response = await send("", signal, body);
  while (response.status === 202) response = await send(`/answers/${(await response.json()).later}`, signal);
  return response;
}
const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted();
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
  signal.addEventListener("abort", stop, { once: true });
});

async function followVideo(started: VideoState, signal: AbortSignal, onProgress: (progress: number | null) => void, pollMs: number): Promise<Blob> {
  let state = started;
  for (let misses = 0; state.status !== "completed";) {
    if (state.status === "failed") throw new Error(state.error);
    onProgress(state.status === "working" ? state.progress ?? null : null);
    await pause(pollMs, signal);
    try { state = await (await send(`/videos/${started.id}`, signal)).json(); misses = 0; } catch (error) {
      if (signal.aborted || (error as { status?: number }).status === 404 || ++misses >= VIDEO_MISSES) throw error;
    }
  }
  return (await send(`/videos/${started.id}/content`, signal)).blob();
}

/** Ask one target; a video is followed until its file is here. */
export async function askTarget(target: TestModelProviderTarget, question: TestQuestion, signal: AbortSignal, onProgress: (progress: number | null) => void = () => {}, pollMs = VIDEO_POLL_MS): Promise<TestAnswer> {
  const route = { providerId: target.providerId, providerAccountId: target.providerAccountId, modelId: target.rawModelId };
  if (question.kind === "speech") {
    const form = new FormData();
    for (const [name, value] of Object.entries(route)) form.set(name, value);
    form.set("file", question.file, question.file.name);
    return { type: "text", text: (await (await sendAndWait(signal, form)).json()).text };
  }
  const response = await sendAndWait(signal, { ...route, ...question });
  if (question.kind === "tts") return { type: "sound", file: await response.blob() };
  const answer = await response.json();
  if (question.kind === "image") return { type: "pictures", pictures: answer.pictures };
  if (question.kind === "video") return { type: "video", file: await followVideo(answer, signal, onProgress, pollMs) };
  if (question.kind === "decision") return { type: "decision", probability: answer.refused ? null : answer.probability };
  return { type: "order", texts: question.texts, results: answer.results, dimensions: answer.dimensions };
}

/** The type of a picture by its first bytes, for a data address. */
export const pictureType = (base64: string) => base64.startsWith("/9j/") ? "image/jpeg" : base64.startsWith("UklGR") ? "image/webp" : base64.startsWith("R0lG") ? "image/gif" : "image/png";
