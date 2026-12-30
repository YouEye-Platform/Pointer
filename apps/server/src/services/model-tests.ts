import { and, eq, notLike, like } from "drizzle-orm";
import { nanoid } from "nanoid";
import { z } from "zod";
import { db, schema } from "../db";
import { hashApiKey } from "../middleware/api-key";
import { registerTestKey, unregisterTestKey } from "./internal-test-keys";
import { invalidateModelResolutionCache } from "./model-resolution";
import { drainUsageWrites } from "./usage-telemetry";

/**
 * Trying one model of one connection: an app that exists only for the test, with that model alone, asks the same
 * routes every other app asks. What is measured is therefore what an app would get.
 */

const NAME = "Temporary model test";
const PREFIX = "test_";
/** Lists of apps and keys leave these out. */
export const notTestInstance = notLike(schema.instances.id, "test\\_%");
export const notTestKey = notLike(schema.apiKeys.id, "test\\_%");

export type TestApp = { instanceId: string; key: string; model: string; session: string; close: () => Promise<void> };

export async function openTestApp(userId: string, route: { modelId: string; providerId: string; providerAccountId: string }): Promise<TestApp> {
  const suffix = nanoid(12);
  const instanceId = `${PREFIX}${suffix}`, keyId = `${PREFIX}key_${suffix}`, key = `ptr_test_${nanoid(32)}`;
  await db.transaction(async tx => {
    await tx.insert(schema.instances).values({ id: instanceId, userId, name: NAME });
    await tx.insert(schema.instanceModels).values({ id: `${PREFIX}model_${suffix}`, instanceId, modelId: route.modelId, providerId: route.providerId,
      providerAccountId: route.providerAccountId, enabled: true, isDefault: true, priority: 0, source: "custom", alias: route.modelId });
    await tx.insert(schema.apiKeys).values({ id: keyId, userId, instanceId, keyHash: await hashApiKey(key), keyPreview: "ptr_test_...", name: NAME, allowedModels: ["*"] });
  });
  invalidateModelResolutionCache(instanceId);
  registerTestKey(keyId);
  let closing: Promise<void> | undefined;
  return { instanceId, key, model: route.modelId, session: `pointer-test-${suffix}`, close: () => closing ??= (async () => {
    await drainUsageWrites();
    unregisterTestKey(keyId);
    invalidateModelResolutionCache(instanceId);
    await db.delete(schema.instances).where(eq(schema.instances.id, instanceId));
  })() };
}

/** At start: tests an earlier process did not finish. */
export async function removeInterruptedTests(): Promise<void> {
  await db.delete(schema.instances).where(and(like(schema.instances.id, "test\\_%"), eq(schema.instances.name, NAME)));
}

// ── What each type is asked ──────────────────────────────────

const text = (max: number) => z.string().trim().min(1).max(max);
const texts = z.array(text(20_000)).min(2).max(20);

/** A test of everything but chat and speech to text, by type. */
export const testQuestion = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("image"), prompt: text(20_000) }),
  z.object({ kind: z.literal("video"), prompt: text(20_000) }),
  z.object({ kind: z.literal("tts"), text: text(4_000), voice: text(100).optional() }),
  z.object({ kind: z.literal("embedding"), query: text(20_000), texts }),
  z.object({ kind: z.literal("rerank"), query: text(20_000), texts }),
  z.object({ kind: z.literal("decision"), text: text(20_000), question: text(2_000) }),
]);
export type TestQuestion = z.infer<typeof testQuestion>;

/** The request an app would send for it. */
export function questionRequest(question: TestQuestion): { path: string; body: Record<string, unknown> } {
  switch (question.kind) {
    case "image": return { path: "/images/generations", body: { prompt: question.prompt, n: 1 } };
    case "video": return { path: "/videos", body: { prompt: question.prompt } };
    case "tts": return { path: "/audio/speech", body: { input: question.text, ...(question.voice ? { voice: question.voice } : {}) } };
    case "embedding": return { path: "/embeddings", body: { input: [question.query, ...question.texts], encoding_format: "float" } };
    case "rerank": return { path: "/rerank", body: { query: question.query, documents: question.texts } };
    case "decision": return { path: "/decisions", body: { input: question.text, questions: [{ type: "predicate", name: "answer", instructions: question.question }] } };
  }
}

export class UnreadableTestAnswer extends Error {}

type Scored = { index: number; score: number };
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const best = (rows: Scored[]) => rows.sort((left, right) => right.score - left.score || left.index - right.index);

function similarity(left: readonly number[], right: readonly number[]): number {
  let product = 0, a = 0, b = 0;
  for (let index = 0; index < left.length; index++) { product += left[index]! * right[index]!; a += left[index]! ** 2; b += right[index]! ** 2; }
  return a && b ? product / Math.sqrt(a * b) : 0;
}

/** What the page shows of an answer: the texts in order of their score, or how likely the answer is yes. */
export function questionResult(question: Extract<TestQuestion, { kind: "embedding" | "rerank" | "decision" }>, answer: unknown): Record<string, unknown> {
  const body = answer && typeof answer === "object" ? answer as Record<string, unknown> : {};
  if (question.kind === "decision") {
    const [given] = Array.isArray(body.answers) ? body.answers as Record<string, unknown>[] : [];
    if (given?.type === "refusal") return { refused: true };
    if (!finite(given?.probability)) throw new UnreadableTestAnswer();
    return { probability: given.probability };
  }
  if (question.kind === "rerank") {
    const rows = (Array.isArray(body.results) ? body.results as Record<string, unknown>[] : []).flatMap(row =>
      Number.isSafeInteger(row?.index) && question.texts[row.index as number] !== undefined && finite(row.relevance_score) ? [{ index: row.index as number, score: row.relevance_score }] : []);
    if (!rows.length) throw new UnreadableTestAnswer();
    return { results: best(rows) };
  }
  const vectors: number[][] = [];
  (Array.isArray(body.data) ? body.data as Record<string, unknown>[] : []).forEach((row, place) => {
    const index = Number.isSafeInteger(row?.index) ? row.index as number : place;
    if (Array.isArray(row?.embedding) && row.embedding.length && row.embedding.every(finite)) vectors[index] = row.embedding;
  });
  const [query, ...others] = vectors;
  if (!query || others.length !== question.texts.length || Array.from(others).some(vector => vector?.length !== query.length)) throw new UnreadableTestAnswer();
  return { dimensions: query.length, results: best(others.map((vector, index) => ({ index, score: similarity(query, vector) }))) };
}

// ── Videos, whose test goes on after the request ─────────────

type VideoTest = { owner: string; app: TestApp; video: string; timer: ReturnType<typeof setTimeout> };
const videos = new Map<string, VideoTest>();
/** How long a test is kept that nobody asks about any more. */
const VIDEO_TEST_MS = 60 * 60_000;

function forget(id: string) {
  const test = videos.get(id);
  if (!test) return;
  videos.delete(id);
  clearTimeout(test.timer);
  void test.app.close().catch(() => console.error("[test-model] A finished video test could not be removed"));
}
const later = (id: string) => { const timer = setTimeout(() => forget(id), VIDEO_TEST_MS); timer.unref(); return timer; };

/** Keep the app of a started video; the id is what the page asks with. */
export function keepVideoTest(owner: string, app: TestApp, video: string): string {
  const id = nanoid();
  videos.set(id, { owner, app, video, timer: later(id) });
  return id;
}

export function videoTest(owner: string, id: string): (Pick<VideoTest, "app" | "video"> & { done: () => void }) | undefined {
  const test = videos.get(id);
  if (!test || test.owner !== owner) return undefined;
  clearTimeout(test.timer);
  test.timer = later(id);
  return { app: test.app, video: test.video, done: () => forget(id) };
}

// ── Answers that take minutes ────────────────────────────────

/**
 * What stands in front of YouEye AI ends a request after a few minutes, and a picture made without a graphics card
 * takes longer. So a request waits this long, then says "later", and the page asks again until the answer is there.
 */
export const answerPatience = { ms: 60_000 };
/** How long an answer is kept, or still worked on, that nobody waits for. */
const UNASKED_MS = 60_000;
type SlowAnswer = { owner: string; answer: Promise<Response>; stop: AbortController; timer?: ReturnType<typeof setTimeout> };
const answers = new Map<string, SlowAnswer>();

function giveUp(id: string) {
  const slow = answers.get(id);
  answers.delete(id);
  slow?.stop.abort();
  // One that came and was never read.
  void slow?.answer.then(response => response.body?.cancel()).catch(() => {});
}

/** Start working on an answer; the id is what `slowAnswer` takes. The signal ends when nobody waits any more. */
export function startAnswer(owner: string, work: (signal: AbortSignal) => Promise<Response>): string {
  const id = nanoid(), stop = new AbortController(), answer = work(stop.signal);
  // A failure is told to whoever asks next.
  answer.catch(() => {});
  answers.set(id, { owner, answer, stop });
  return id;
}

/** The answer, or 202 `{later: id}` while it is worked on. A page that goes away ends the work. */
export async function slowAnswer(owner: string, id: string, gone: AbortSignal): Promise<Response | undefined> {
  const slow = answers.get(id);
  if (!slow || slow.owner !== owner) return undefined;
  clearTimeout(slow.timer);
  const waited = Promise.withResolvers<"later">();
  const patience = setTimeout(() => waited.resolve("later"), answerPatience.ms), left = () => waited.resolve("later");
  gone.addEventListener("abort", left, { once: true });
  if (gone.aborted) left();
  try {
    const answer = await Promise.race([slow.answer, waited.promise]);
    if (answer !== "later") { answers.delete(id); return answer; }
    if (gone.aborted) giveUp(id);
    else { slow.timer = setTimeout(() => giveUp(id), UNASKED_MS); slow.timer.unref(); }
    return Response.json({ later: id }, { status: 202 });
  } catch (error) {
    answers.delete(id);
    throw error;
  } finally {
    clearTimeout(patience);
    gone.removeEventListener("abort", left);
  }
}
