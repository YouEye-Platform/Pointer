import { Hono, type Context } from "hono";
import { and, eq, isNotNull, notExists, or } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "../db";
import { authMiddleware, type AuthUser } from "../middleware/auth";
import { prepareAppProviderModels } from "../services/app-providers";
import { syncEngineCatalog } from "../services/engine-catalog";
import {
  keepVideoTest, openTestApp, questionRequest, questionResult, slowAnswer, startAnswer, testQuestion, UnreadableTestAnswer, videoTest, type TestApp,
  type TestQuestion,
} from "../services/model-tests";
import { storedModelKinds, storedVoices } from "../services/model-kind";
import { publicPicture } from "../services/image-requests";
import { ownerServedKinds } from "../services/relay";
import { UnreadableAnswerError } from "../services/relay-answer";
import { buildTestModelTargets } from "../services/test-model-targets";
import { compareRecommended } from "../services/catalog-ranking";
import { loadCatalog } from "./catalog";
import { allowLongLivedStream, type PointerRuntimeBindings } from "../http-runtime";
import inferenceRoutes from "./inference";
import relayRoutes, { AUDIO_FILE_MAX_BYTES } from "./relay";
import relayImageRoutes from "./relay-images";
import relayQuestionRoutes from "./relay-questions";
import relayVideoRoutes from "./relay-videos";
import { validationErrorBody } from "../services/validation-errors";

type TestEnv = { Variables: { user: AuthUser }; Bindings: PointerRuntimeBindings };
const app = new Hono<TestEnv>();
app.use("*", authMiddleware);

/** The routes an app asks, as one: a test asks them as any other app does. */
const routes = new Hono();
for (const route of [inferenceRoutes, relayVideoRoutes, relayRoutes, relayImageRoutes, relayQuestionRoutes]) routes.route("/", route);

const routeSchema = z.object({ providerId: z.string().min(1), providerAccountId: z.string().min(1), modelId: z.string().min(1) });
const chatSchema = z.object({
  prompt: z.string().min(1).max(20_000),
  stream: z.boolean().default(true),
  maxTokens: z.number().int().min(1).max(4096).default(256),
});

const inventoryRepairs = new Map<string, Promise<unknown>>();
const INVENTORY_RETRY_MS = 30_000;

async function repairMissingModelInventory(owner: string) {
  const missing = await db.select({ id: schema.providerAccounts.id }).from(schema.providerAccounts).where(and(
    eq(schema.providerAccounts.userId, owner),
    eq(schema.providerAccounts.status, "active"),
    isNotNull(schema.providerAccounts.engineProvider),
    notExists(db.select({ id: schema.providerAccountModels.id }).from(schema.providerAccountModels)
      .where(eq(schema.providerAccountModels.providerAccountId, schema.providerAccounts.id))),
  )).orderBy(schema.providerAccounts.id);
  if (!missing.length) return;

  const key = JSON.stringify([owner, ...missing.map(account => account.id)]);
  let repair = inventoryRepairs.get(key);
  if (!repair) {
    // An active connection can legitimately have no models. Wait briefly before probing an empty inventory again.
    repair = syncEngineCatalog(owner, false)
      .catch(() => console.warn("[test-model] Connected model discovery could not finish"))
      .finally(() => setTimeout(() => inventoryRepairs.delete(key), INVENTORY_RETRY_MS).unref());
    inventoryRepairs.set(key, repair);
  }
  await repair;
}

app.get("/targets", async (c) => {
  const user = c.get("user");
  if (user.mode === "managed") await prepareAppProviderModels(user.ownerUserId);
  await repairMissingModelInventory(user.ownerUserId);
  const rows = await db.select({
    providerId: schema.providers.id,
    providerName: schema.providers.name,
    providerStatus: schema.providers.status,
    providerManifestPath: schema.providers.manifestPath,
    providerAccountId: schema.providerAccounts.id,
    providerAccountNickname: schema.providerAccounts.nickname,
    modelId: schema.providerModels.modelId,
    providerModelId: schema.providerModels.providerModelId,
    catalogEntityId: schema.providerModels.catalogEntityId,
    canonicalModelId: schema.providerModels.canonicalModelId,
    canonicalName: schema.modelCatalog.name,
    rawMetadata: schema.providerModels.rawMetadata,
    engineProvider: schema.providerAccounts.engineProvider,
  }).from(schema.providerAccountModels)
    .innerJoin(schema.providerAccounts, eq(schema.providerAccountModels.providerAccountId, schema.providerAccounts.id))
    .leftJoin(schema.providerKeys, eq(schema.providerKeys.providerAccountId, schema.providerAccounts.id))
    .innerJoin(schema.providerModels, eq(schema.providerAccountModels.providerModelId, schema.providerModels.id))
    .innerJoin(schema.providers, eq(schema.providerModels.providerId, schema.providers.id))
    .leftJoin(schema.modelCatalog, eq(schema.providerModels.canonicalModelId, schema.modelCatalog.modelId))
    .where(and(
      eq(schema.providerAccounts.userId, user.ownerUserId),
      eq(schema.providerAccounts.status, "active"),
      or(isNotNull(schema.providerKeys.id), isNotNull(schema.providerAccounts.engineProvider)),
      eq(schema.providers.status, "active")
    ));

  const catalog = await loadCatalog(user.ownerUserId);
  const orderedCatalog = catalog?.items.slice().sort(compareRecommended) ?? [];
  const serves = await ownerServedKinds(user.ownerUserId);
  const targetResult = buildTestModelTargets(rows.map(({ rawMetadata, engineProvider, ...row }) => {
    const kinds = storedModelKinds(rawMetadata).filter(kind => !engineProvider || serves(engineProvider).includes(kind));
    return { ...row, kinds, voices: kinds.includes("tts") ? storedVoices(rawMetadata) : undefined };
  }), orderedCatalog.map((item) => item.id));
  const catalogById = new Map(orderedCatalog.map((item) => [item.id, item]));
  return c.json({
    ...targetResult,
    models: targetResult.models.map((model) => {
      const catalogItem = catalogById.get(model.id);
      return {
        ...model,
        creator: catalogItem?.creator ?? null,
        modelIconKey: catalogItem?.modelIconKey ?? catalogItem?.creatorIconKey ?? null,
        aliases: catalogItem?.aliases.map((alias) => alias.alias) ?? [],
      };
    }),
  });
});

type TestContext = Context<TestEnv>;

/** The model of a connection of this person that a test names. */
async function testRoute(c: TestContext, { providerId, providerAccountId, modelId }: z.infer<typeof routeSchema>) {
  const [rawProviderModel] = await db.select().from(schema.providerModels).where(and(
      eq(schema.providerModels.providerId, providerId),
      eq(schema.providerModels.providerModelId, modelId),
    )).limit(1);
  const [namedProviderModel] = rawProviderModel ? [] : await db.select().from(schema.providerModels).where(and(
    eq(schema.providerModels.providerId, providerId),
    or(
      eq(schema.providerModels.modelId, modelId),
      eq(schema.providerModels.canonicalModelId, modelId),
    ),
  )).limit(1);
  const providerModel = rawProviderModel ?? namedProviderModel;
  if (!providerModel) return c.json({ error: "Model is not available from that provider" }, 404);
  const [account] = await db.select({ id: schema.providerAccounts.id }).from(schema.providerAccounts)
    .innerJoin(schema.providerAccountModels, and(
      eq(schema.providerAccountModels.providerAccountId, schema.providerAccounts.id),
      eq(schema.providerAccountModels.providerModelId, providerModel.id),
    ))
    .where(and(
      eq(schema.providerAccounts.userId, c.get("user").ownerUserId),
      eq(schema.providerAccounts.providerId, providerId),
      eq(schema.providerAccounts.id, providerAccountId),
      isNotNull(schema.providerAccounts.engineProvider),
      eq(schema.providerAccounts.status, "active"),
    )).limit(1);
  if (!account) return c.json({ error: "Provider connection is not configured" }, 400);
  return { modelId: providerModel.modelId, providerId, providerAccountId };
}

/** Ask as the test's app does. */
const ask = (signal: AbortSignal, test: TestApp, path: string, body?: Record<string, unknown> | FormData) => routes.fetch(new Request(`http://pointer.test${path}`, {
  method: body ? "POST" : "GET", signal,
  headers: { "x-opencode-session": test.session, authorization: `Bearer ${test.key}`, ...(body && !(body instanceof FormData) ? { "content-type": "application/json" } : {}) },
  ...(body ? { body: body instanceof FormData ? body : JSON.stringify({ model: test.model, ...body }) } : {}),
}));

/** A refusal as the page shows it, without what a provider wrote. */
async function refusal(response: Response) {
  let message = "Provider test failed";
  try {
    const candidate = (await response.json() as { error?: { message?: unknown } })?.error?.message;
    if (typeof candidate === "string" && !candidate.startsWith("Provider error:")) message = candidate;
  } catch { /* Return the stable error without upstream content. */ }
  return Response.json({ error: message, upstreamStatus: response.status }, { status: 502 });
}

/** Hand the answer on as it comes; `ended` runs once, however that ends. */
function streamed(response: Response, ended: (complete: boolean) => Promise<void> | void) {
  const reader = response.body!.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read();
        if (!chunk.done) return controller.enqueue(chunk.value);
        controller.close();
        await ended(true);
      } catch (error) {
        await ended(false);
        controller.error(error);
      }
    },
    async cancel(reason) {
      await reader.cancel(reason);
      await ended(false);
    },
  });
  return new Response(body, { status: response.status, headers: response.headers });
}

type VideoAnswer = { id?: unknown; status?: unknown; progress?: unknown; error?: { message?: unknown } | null };
/** A video job as the page follows it. */
const videoState = (id: string, job: VideoAnswer) => ({ id, status: job.status === "completed" || job.status === "failed" ? job.status : job.status === "in_progress" ? "working" : "waiting",
  ...(typeof job.progress === "number" ? { progress: job.progress } : {}),
  ...(job.status === "failed" ? { error: typeof job.error?.message === "string" ? job.error.message : "The video could not be made" } : {}) });

app.post("/", async (c) => {
  // A model on a slow computer may need minutes before the first byte.
  allowLongLivedStream(c.env, c.req.raw, true);
  let given: Record<string, unknown>, audio: File | undefined;
  try {
    if (/^multipart\/form-data\b/i.test(c.req.header("content-type") ?? "")) {
      const form = await c.req.formData();
      const file = form.get("file");
      if (!(file instanceof File) || !file.size || file.size > AUDIO_FILE_MAX_BYTES) return c.json({ error: "An audio file is required" }, 400);
      audio = file;
      given = { ...Object.fromEntries([...form.entries()].filter(([, value]) => typeof value === "string")), kind: "speech" };
    } else given = await c.req.json();
  } catch { return c.json({ error: "The request could not be read" }, 400); }
  const named = routeSchema.safeParse(given);
  if (!named.success) return c.json(validationErrorBody(named.error), 400);
  const chat = given.kind === undefined || given.kind === "chat" ? chatSchema.safeParse(given) : undefined;
  const question = chat || audio ? undefined : testQuestion.safeParse(given);
  for (const parsed of [chat, question]) if (parsed && !parsed.success) return c.json(validationErrorBody(parsed.error), 400);
  const route = await testRoute(c, named.data);
  if (route instanceof Response) return route;

  const owner = c.get("user").id, test = await openTestApp(owner, route);
  if (!chat?.data) return (await slowAnswer(owner, startAnswer(owner, signal => answered(owner, test, audio ?? question!.data!, signal)), c.req.raw.signal))!;
  // Every way out closes the test's app, but for a stream, which closes it when it ends.
  let kept = false;
  try {
    const { prompt, stream, maxTokens } = chat.data;
    const response = await ask(c.req.raw.signal, test, "/chat/completions", { messages: [{ role: "user", content: prompt }], stream, max_tokens: maxTokens,
      ...(stream ? { stream_options: { include_usage: true } } : {}) });
    if (!response.ok) return await refusal(response);
    if (!stream || !response.body) return new Response(await response.arrayBuffer(), { status: response.status, headers: response.headers });
    kept = true;
    return streamed(response, () => test.close());
  } finally {
    if (!kept) await test.close();
  }
});

const unreadable = () => Response.json({ error: "The provider's answer could not be read" }, { status: 502 });

/** Ask a clip or a question of any type but chat, and make of the answer what the page shows. Closes the test's app. */
async function answered(owner: string, test: TestApp, asked: File | TestQuestion, signal: AbortSignal): Promise<Response> {
  // A made voice and a video close it when they end.
  let kept = false;
  try {
    if (asked instanceof File) {
      const form = new FormData();
      form.set("model", test.model);
      form.set("file", asked, asked.name || "recording");
      const response = await ask(signal, test, "/audio/transcriptions", form);
      if (!response.ok) return await refusal(response);
      // A server may answer with the text alone.
      const said = await response.text();
      let text: unknown = said;
      try { const body = JSON.parse(said); if (body && typeof body === "object") text = body.text; } catch { /* the text itself */ }
      return typeof text === "string" ? Response.json({ text }) : unreadable();
    }
    const { path, body } = questionRequest(asked);
    const response = await ask(signal, test, path, body);
    if (!response.ok) return await refusal(response);
    if (asked.kind === "tts") {
      if (!response.body) return unreadable();
      kept = true;
      return streamed(response, () => test.close());
    }
    const answer = await response.json();
    if (asked.kind === "image") {
      const pictures: string[] = [];
      for (const row of Array.isArray(answer?.data) ? answer.data as { b64_json?: unknown; url?: unknown }[] : []) {
        if (typeof row?.b64_json === "string") pictures.push(row.b64_json);
        // A link to the internet: this page may load pictures only from here.
        else if (typeof row?.url === "string") pictures.push(await publicPicture(row.url, signal).catch(() => { throw new UnreadableAnswerError(); }));
      }
      return pictures.length ? Response.json({ pictures }) : unreadable();
    }
    if (asked.kind === "video") {
      if (typeof answer?.id !== "string") return unreadable();
      if (answer.status === "failed") return Response.json(videoState("", answer));
      kept = true;
      return Response.json(videoState(keepVideoTest(owner, test, answer.id), answer));
    }
    return Response.json(questionResult(asked, answer));
  } catch (error) {
    if (error instanceof UnreadableTestAnswer || error instanceof UnreadableAnswerError) return unreadable();
    throw error;
  } finally {
    if (!kept) await test.close();
  }
}

const over = (c: TestContext) => c.json({ error: "This test is over; start it again" }, 404);

app.get("/answers/:id", async (c) => {
  allowLongLivedStream(c.env, c.req.raw, true);
  return await slowAnswer(c.get("user").id, c.req.param("id"), c.req.raw.signal) ?? over(c);
});

app.get("/videos/:id", async (c) => {
  const id = c.req.param("id");
  const test = videoTest(c.get("user").id, id);
  if (!test) return over(c);
  const response = await ask(c.req.raw.signal, test.app, `/videos/${test.video}`);
  if (!response.ok) return refusal(response);
  const state = videoState(id, await response.json());
  if (state.status === "failed") test.done();
  return c.json(state);
});

app.get("/videos/:id/content", async (c) => {
  allowLongLivedStream(c.env, c.req.raw, true);
  const test = videoTest(c.get("user").id, c.req.param("id"));
  if (!test) return over(c);
  const response = await ask(c.req.raw.signal, test.app, `/videos/${test.video}/content`);
  if (!response.ok || !response.body) return refusal(response);
  return streamed(response, complete => { if (complete) test.done(); });
});

export default app;
