import { expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import { createStandaloneApp } from "../app";
import { db, schema } from "../db";
import { signJwt } from "../middleware/auth";

const enabled = process.env.POINTER_ENGINE_POSTGRES_TEST === "1";
if (enabled && !new URL(process.env.DATABASE_URL!).pathname.endsWith("/pointer_engine_test"))
  throw new Error("Stats acceptance requires the disposable engine test database");
(enabled ? test : test.skip)("usage totals and daily/provider breakdown exceed int32 without losing numeric JSON and name the provider", async () => {
  const id = "stats-overflow-" + crypto.randomUUID();
  await db.insert(schema.users).values({ id, kind: "local", email: `${id}@example.test`, name: "Stats fixture", passwordHash: "fixture", role: "user" });
  await db.insert(schema.providers).values({ id: `${id}-provider`, name: "openrouter", type: "openai-compatible", baseUrl: "https://openrouter.ai/api/v1" });
  try {
    await db.insert(schema.usageLogs).values([0, 1].map(index => ({ id: `${id}-${index}`, userId: id,
      modelId: "fixture", providerId: `${id}-provider`, inputTokens: 1_500_000_000, outputTokens: 1_500_000_000,
      cachedTokens: 1_500_000_000, cacheReadTokens: 1_500_000_000 })));
    const token = await signJwt({ id, email: `${id}@example.test`, name: "Stats fixture", role: "user" });
    const app = createStandaloneApp();
    for (const path of ["/api/stats/summary", `/api/stats/provider/${id}-provider`, "/api/stats/breakdown?group=provider"]) {
      const response = await app.request(path, { headers: { authorization: `Bearer ${token}` } });
      expect(response.status).toBe(200);
      const body = await response.json() as any;
      const totals = body.totals ?? body.items[0];
      expect(totals.inputTokens).toBe(3_000_000_000);
      expect(totals.outputTokens).toBe(3_000_000_000);
      // Screens show the provider's own name, never its opaque row id.
      if (body.items) expect(body.items[0].label).toBe("openrouter");
      if (body.totals) {
        expect(body.recent[0].providerName).toBe("openrouter");
        expect(totals.cachedTokens).toBe(6_000_000_000);
        expect(body.daily[0].inputTokens).toBe(3_000_000_000);
      }
    }
    await db.insert(schema.usageLogs).values([{ quantity: "2", costUsd: "0.04" }, { quantity: "1" }, { quantity: null, outcome: "upstream_error" }].map((row, index) => ({ id: `${id}-picture-${index}`,
      userId: id, modelId: "brush", providerId: `${id}-provider`, kind: "image", unit: "pictures", ...row })));
    const summary = async (query = "") => await (await app.request(`/api/stats/summary${query}`, { headers: { authorization: `Bearer ${token}` } })).json() as any;
    const all = await summary();
    // Rows of an older release name no type: they are chats.
    expect(all.jobs).toEqual([
      { kind: "image", requests: 3, successful: 2, unit: "pictures", quantity: 3, unmeasured: 0, inputTokens: 0, outputTokens: 0, totalCost: 0.04, knownCostSamples: 1 },
      { kind: "chat", requests: 2, successful: 2, unit: "tokens", quantity: null, unmeasured: 2, inputTokens: 3_000_000_000, outputTokens: 3_000_000_000, totalCost: null, knownCostSamples: 0 },
    ]);
    expect(all.recent.find((row: any) => row.id === `${id}-picture-0`)).toMatchObject({ kind: "image", unit: "pictures", quantity: 2 });
    expect([(await summary("?kind=image")).totals.requests, (await summary("?kind=chat")).totals.requests, (await summary("?kind=tts")).totals.requests]).toEqual([3, 2, 0]);
  } finally {
    await db.delete(schema.usageLogs).where(eq(schema.usageLogs.userId, id));
    await db.delete(schema.users).where(eq(schema.users.id, id));
    await db.delete(schema.providers).where(eq(schema.providers.id, `${id}-provider`));
  }
});
