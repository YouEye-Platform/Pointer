import { and, eq, inArray, lt } from "drizzle-orm";
import { nanoid } from "nanoid";
import { db, schema } from "../db";
import { ownFile } from "./image-requests";
import { isRelayRefusal, relayConnection, relayFetch, relayUrl, RelayTimeoutError } from "./relay";
import { parseJson, readAnswer, relayFailure } from "./relay-answer";
import type { VideoStyle } from "./video-requests";

/**
 * Videos of a server that has no jobs (LocalAI): one request that answers when the video is finished, which can take
 * an hour. Pointer keeps the job, makes the request in the background and remembers where the server put the file.
 * An app's videos are made one after another, so that one app cannot take the server for itself.
 */

export type StoredVideoJob = typeof schema.videoJobs.$inferSelect;
export type VideoRefusal = { status: number; body: unknown };
type Request = { userId: string; instanceId: string; connection: string; model: string; style: VideoStyle; seconds?: string; size?: string; body: Record<string, unknown> };
/** `refused`: the provider said no; without it a failed job may have done its work. */
type Ended = (result: { ok: boolean; refused: boolean; status: number; latencyMs: number }) => void;

/** Jobs of one app that may wait for their turn, the one being made included. */
export const MAX_APP_JOBS = 4;
const KEEP_MS = 30 * 24 * 60 * 60_000;
/** A slow computer needs its time; a server that never answers must not hold an app's later videos for good. */
const VIDEO_TIMEOUT_MS = 6 * 60 * 60_000;
const ANSWER_LIMIT = 4 * 1024 * 1024;

export const INTERRUPTED = "YouEye AI was restarted while this video was being made; ask for it again";

/** The jobs this process works on: a stored job that is not among them was cut off by a restart. */
const live = new Map<string, string>();
const turns = new Map<string, Promise<unknown>>();

export const waitingVideoJobs = (instanceId: string) => [...live.values()].filter(owner => owner === instanceId).length;

class JobFailure extends Error {
  constructor(message: string, readonly refusal?: VideoRefusal) { super(message); }
}

async function makeVideo(request: Request): Promise<{ file: string }> {
  // Read again when its turn comes: the app may have a new address by then.
  const connection = await relayConnection(request.userId, request.connection);
  if (isRelayRefusal(connection)) throw new JobFailure(connection.message, { status: 503, body: { error: { message: connection.message } } });
  const response = await relayFetch(connection, relayUrl(connection.baseUrl.replace(/\/v1\/*$/, ""), "/video"), {
    body: new TextEncoder().encode(JSON.stringify(request.body)), contentType: "application/json", headerTimeoutMs: VIDEO_TIMEOUT_MS });
  const answer = parseJson(await readAnswer(response, ANSWER_LIMIT));
  if (!response.ok) throw new JobFailure(relayFailure(response.status, answer, request.model, "video").message, { status: response.status, body: answer });
  const [made] = Array.isArray((answer as { data?: unknown } | undefined)?.data) ? (answer as { data: { url?: unknown }[] }).data : [];
  if (typeof made?.url !== "string" || !made.url) throw new JobFailure("The provider answered without a video");
  const own = await ownFile(made.url, connection);
  if (!own && !/^https:\/\//i.test(made.url)) throw new JobFailure("The provider's video is at an address that cannot be reached");
  // Its path only: the server's address is looked up again when the video is read.
  return { file: own ? own.slice(new URL(own).origin.length) : made.url };
}

async function runJob(id: string, request: Request, ended: Ended): Promise<VideoRefusal | undefined> {
  const started = performance.now();
  let failure: JobFailure | undefined;
  let file: string | undefined;
  try {
    await db.update(schema.videoJobs).set({ state: "in_progress" }).where(eq(schema.videoJobs.id, id));
    ({ file } = await makeVideo(request));
  } catch (error) {
    failure = error instanceof JobFailure ? error
      : new JobFailure(error instanceof RelayTimeoutError ? "The provider did not finish the video in time" : "The connection to the provider broke off while the video was being made");
  }
  ended({ ok: !failure, refused: Boolean(failure?.refusal), status: failure ? failure.refusal?.status ?? 502 : 200, latencyMs: Math.round(performance.now() - started) });
  try {
    await db.update(schema.videoJobs).set({ state: failure ? "failed" : "completed", file: file ?? null, error: failure?.message.slice(0, 500) ?? null, finishedAt: new Date() })
      .where(eq(schema.videoJobs.id, id));
  } catch { console.error("[pointer] The result of a video could not be saved"); } finally { live.delete(id); }
  return failure && (failure.refusal ?? { status: 502, body: { error: { message: failure.message } } });
}

/** Start a job, or put it behind the app's others. `refused` answers when it has ended: why it failed, or nothing. */
export async function startVideoJob(request: Request, ended: Ended): Promise<{ job: StoredVideoJob; refused: Promise<VideoRefusal | undefined> }> {
  const id = nanoid();
  live.set(id, request.instanceId);
  let job: StoredVideoJob | undefined;
  try {
    [job] = await db.insert(schema.videoJobs).values({ id, userId: request.userId, instanceId: request.instanceId, connection: request.connection,
      model: request.model, style: request.style, state: "waiting", seconds: request.seconds ?? null, size: request.size ?? null }).returning();
  } catch (error) { live.delete(id); throw error; }
  void db.delete(schema.videoJobs).where(lt(schema.videoJobs.createdAt, new Date(Date.now() - KEEP_MS))).catch(() => {});
  const refused = (turns.get(request.instanceId) ?? Promise.resolve()).then(() => runJob(id, request, ended));
  const turn = refused.catch(() => undefined);
  turns.set(request.instanceId, turn);
  void turn.then(() => { if (turns.get(request.instanceId) === turn) turns.delete(request.instanceId); });
  return { job: job!, refused };
}

/** A job of this app, as it is now. */
export async function readVideoJob(id: string, userId: string, instanceId: string): Promise<StoredVideoJob | undefined> {
  // Asked before the row is read: a job that ends in between is then read as it was, not as cut off.
  const working = live.has(id);
  const [job] = await db.select().from(schema.videoJobs)
    .where(and(eq(schema.videoJobs.id, id), eq(schema.videoJobs.userId, userId), eq(schema.videoJobs.instanceId, instanceId))).limit(1);
  if (!job || job.state === "completed" || job.state === "failed" || working) return job;
  return { ...job, state: "failed", error: INTERRUPTED };
}

/** A refused job was never one. */
export const forgetVideoJob = (id: string) => db.delete(schema.videoJobs).where(eq(schema.videoJobs.id, id));

/** At start: what an earlier process was making is not made any more. */
export async function failInterruptedVideoJobs(): Promise<void> {
  await db.update(schema.videoJobs).set({ state: "failed", error: INTERRUPTED, finishedAt: new Date() })
    .where(inArray(schema.videoJobs.state, ["waiting", "in_progress"]));
}
