import { expect, test, type Page } from "@playwright/test";

const DAY = 86_400_000;
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/** Usage on scattered days of the last 90, a provider known by its engine name, and request outcomes
 *  as the server records them. */
async function mockOverview(page: Page, more: { jobs?: object[]; recent?: object[] } = {}) {
  const now = Date.now();
  const daily = [89, 60, 31, 30, 12, 3, 0].map((ago, index) => ({ date: isoDay(now - ago * DAY), requests: 3 + index * 5, successful: 2 + index * 5, cost: 0.5, inputTokens: 1000, outputTokens: 500, successRate: 90 }));
  const recent = ["client_abort", "incomplete_stream", "upstream_error", "success"].map((outcome, index) => ({
    id: `request-${index}`, modelId: "example-org/an-unusually-long-model-identifier-with-a-date-20261206:extended", providerId: "ep_0123456789abcdef0123456789abcdef",
    providerName: "openrouter", instanceId: null, apiKeyId: null, source: index ? "proxy" : "test", outcome, statusCode: outcome === "success" ? 200 : 502,
    inputTokens: 123456, outputTokens: 7890, costUsd: 0.0123, latencyMs: 12345, ttfbMs: 678, tokensPerSecond: 42.5, createdAt: new Date(now - index * 60_000).toISOString(),
  }));
  const stats = {
    days: 90, sample: { requests: 120, confidence: "high" },
    totals: { requests: 120, successful: 119, errors: 1, successRate: 99.2, totalCost: 3.5, knownCostSamples: 1, inputTokens: 7000, outputTokens: 3500, cachedTokens: 0 },
    latency: { samples: 120, p50: 900, p95: 2100, p99: 4000, avg: 1000 }, ttfb: { samples: 120, p50: 300, p95: 800 },
    throughput: { samples: 120, avg: 40, p50: 38 }, daily, recent: [...recent, ...(more.recent ?? []).map(row => ({ ...recent[3], ...row }))], jobs: more.jobs,
  };
  await page.addInitScript(() => localStorage.setItem("pointer_token", "fixture-only-jwt"));
  await page.route("**/api/**", async route => {
    const url = new URL(route.request().url());
    const json = (body: unknown) => route.fulfill({ json: body });
    if (url.pathname === "/api/auth/me") return json({ id: "fixture", email: "fixture@example.test", name: "Fixture", role: "user" });
    if (url.pathname === "/api/connections/provider-presets") return json({ providers: [{ id: "openrouter", label: "OpenRouter", adapter: "openai-chat", baseUrl: "https://openrouter.example.test/v1", auth: "key" }] });
    if (url.pathname === "/api/connections/oauth/providers") return json({ providers: [] });
    if (url.pathname === "/api/connections/providers") return json([{ name: "openrouter", adapter: "openai-chat", baseUrl: "https://openrouter.example.test/v1", hasApiKey: true, disabled: false }]);
    if (url.pathname === "/api/connections/models") return json([{ provider: "openrouter", id: "one-model", namespaced: "openrouter/one-model" }]);
    if (url.pathname === "/api/stats/summary") return json({ ...stats, days: Number(url.searchParams.get("days")) });
    if (url.pathname === "/api/stats/breakdown") {
      const group = url.searchParams.get("group");
      const id = group === "outcome" ? "client_abort" : group === "provider" ? "ep_0123456789abcdef0123456789abcdef" : "model-entity-1";
      return json({ group, items: [{ id, label: group === "provider" ? "openrouter" : null, requests: 120, successful: 119, inputTokens: 7000, outputTokens: 3500, totalCost: 3.5, avgLatency: 1000, avgTtfb: 300, successRate: 99.2 }] });
    }
    return route.fulfill({ status: 404, json: { error: "Unexpected fixture operation" } });
  });
}

test("usage of every type is in its own unit, and a cost nobody gave is unknown", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const job = { requests: 4, successful: 4, unmeasured: 0, inputTokens: 0, outputTokens: 0, totalCost: null, knownCostSamples: 0 };
  await mockOverview(page, {
    jobs: [{ ...job, kind: "speech", unit: "seconds", quantity: 90, unmeasured: 1 }, { ...job, kind: "image", unit: "pictures", quantity: 5, totalCost: 0.084, knownCostSamples: 2 },
      { ...job, kind: "tts", unit: "characters", quantity: 1 }, { ...job, kind: "chat", unit: "tokens", quantity: null, unmeasured: 4, inputTokens: 7000, outputTokens: 3500, totalCost: 3.5, knownCostSamples: 4 }],
    recent: [{ id: "picture", modelId: "painter", kind: "image", unit: "pictures", quantity: 1, costUsd: null, inputTokens: 0, outputTokens: 0 },
      { id: "refused", modelId: "voice", kind: "tts", unit: "characters", quantity: null, outcome: "upstream_error", statusCode: 500 }],
  });
  const asked: string[] = [];
  page.on("request", request => { if (request.url().includes("/api/stats/")) asked.push(new URL(request.url()).searchParams.get("kind") ?? ""); });
  await page.goto("/dashboard");
  const types = page.locator("#types tbody tr");
  await expect(types).toHaveCount(4);
  await expect(types.nth(0)).toContainText("7K in, 3.5K out");
  await expect(types.nth(1)).toContainText("5 pictures");
  await expect(types.nth(1)).toContainText("$0.084Unknown for 2");
  await expect(types.nth(2)).toContainText("1.5 minutesUnknown for 1");
  await expect(types.nth(3)).toContainText("1 character");
  await expect(types.nth(3)).toContainText("Unknown");

  const recent = page.locator("#recent tbody tr");
  await expect(recent.filter({ hasText: "painter" })).toContainText("OpenRouter, Images");
  await expect(recent.filter({ hasText: "painter" }).locator('[data-label="Amount"]')).toHaveText("1 picture");
  await expect(recent.filter({ hasText: "painter" }).locator('[data-label="Cost"]')).toHaveText("Unknown");
  await expect(recent.filter({ hasText: "voice" }).locator('[data-label="Amount"]')).toHaveText("–");
  await expect(recent.first().locator('[data-label="Amount"]')).toHaveText("123,456 / 7,890 tokens");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  await types.nth(1).getByRole("button", { name: "Images" }).click();
  await expect(page.locator("#breakdown").getByLabel("Type")).toHaveValue("image");
  await expect.poll(() => asked.filter(kind => kind === "image").length).toBe(2);
});

/** The visible dates under the chart: none overlaps another, and all stay inside the chart. */
async function axisDates(page: Page) {
  return page.locator(".chart-x").evaluate((axis) => {
    const frame = axis.getBoundingClientRect();
    const boxes = [...axis.children].map(label => ({ text: label.textContent, box: label.getBoundingClientRect() })).filter(label => label.box.width > 0);
    const overlaps = boxes.slice(1).filter((label, index) => label.box.left < boxes[index].box.right + 4).map(label => label.text);
    const outside = boxes.filter(label => label.box.left < frame.left - 0.5 || label.box.right > frame.right + 0.5).map(label => label.text);
    return { texts: boxes.map(label => label.text), overlaps, outside };
  });
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`overview at ${viewport.width} px: plain words, real plurals, a readable axis and no sideways scrolling`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await mockOverview(page);
    await page.goto("/dashboard");
    await page.getByRole("button", { name: "90 days", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Last 90 days" })).toBeVisible();
    await expect(page.getByText("1 error", { exact: true })).toBeVisible();
    await expect(page.getByText("from 1 priced request", { exact: true })).toBeVisible();
    await expect(page.getByText("1 provider connected, 1 model discovered.", { exact: false })).toBeVisible();

    const recent = page.locator("#recent");
    await expect(recent.getByText("Cancelled", { exact: false })).toBeVisible();
    await expect(recent.getByText("Answer cut off", { exact: false })).toBeVisible();
    await expect(recent.getByText("Provider error", { exact: false })).toBeVisible();
    await expect(recent.getByText("OpenRouter").first()).toBeVisible();
    for (const code of ["client_abort", "incomplete_stream", "upstream_error", "ep_0123"]) await expect(page.locator("main")).not.toContainText(code);

    // Ninety-one days of bars, the dates spread out and inside the chart.
    await expect(page.locator(".chart-bar")).toHaveCount(91);
    const axis = await axisDates(page);
    expect(axis.overlaps, axis.texts.join(" | ")).toEqual([]);
    expect(axis.outside, axis.texts.join(" | ")).toEqual([]);
    expect(axis.texts.length).toBeLessThanOrEqual(viewport.width < 640 ? 4 : 7);
    expect(axis.texts.at(-1)).toBe("Today");

    // The disclosure under the chart shows the design's chevron, not the browser's triangle.
    const summary = page.locator(".chart-card summary");
    expect(await summary.evaluate(element => getComputedStyle(element).display)).not.toBe("list-item");
    await expect(summary.locator(".icon")).toHaveCount(1);

    // Neither the page nor the requests table scrolls sideways.
    const widths = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, viewport: document.documentElement.clientWidth,
      table: [...document.querySelectorAll("#recent .table-wrap, #breakdown .table-wrap")].map(wrap => wrap.scrollWidth - wrap.clientWidth) }));
    expect(widths.page).toBeLessThanOrEqual(widths.viewport);
    if (viewport.width < 640) expect(widths.table).toEqual([0, 0]);

    await page.getByLabel("Group by").selectOption("provider");
    await expect(page.locator("#breakdown td.lead")).toHaveText("OpenRouter");
    await page.getByLabel("Group by").selectOption("outcome");
    await expect(page.locator("#breakdown td.lead")).toHaveText("Cancelled");
    await page.screenshot({ path: `test-results/pointer-overview-${viewport.width}.png`, fullPage: true });
  });
}

test("overview: round axis marks on the gridlines, small costs that stay visible, and rows that filter", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mockOverview(page);
  const now = Date.now();
  const breakdowns: URLSearchParams[] = [];
  // Routes added later answer first: the same overview with fifty requests on its busiest day and costs below a cent.
  await page.route("**/api/stats/**", async route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/stats/summary") return route.fulfill({ json: {
      days: Number(url.searchParams.get("days")), sample: { requests: 61, confidence: "high" },
      totals: { requests: 61, successful: 61, errors: 0, successRate: 100, totalCost: 0.00012, knownCostSamples: 61, inputTokens: 700, outputTokens: 350, cachedTokens: 0 },
      latency: { samples: 61, p50: 900, p95: 2100, p99: 4000, avg: 1000 }, ttfb: { samples: 61, p50: 300, p95: 800 }, throughput: { samples: 61, avg: 40, p50: 38 },
      daily: [{ date: isoDay(now - 2 * DAY), requests: 50, successful: 50, cost: 0.0001, inputTokens: 600, outputTokens: 300, successRate: 100 },
        { date: isoDay(now - DAY), requests: 11, successful: 11, cost: 0.00002, inputTokens: 100, outputTokens: 50, successRate: 100 }],
      recent: [{ id: "request-routing", modelId: "one-model", providerId: "group-routing", providerName: null, instanceId: null, apiKeyId: null, source: "proxy", outcome: "success", statusCode: 200,
        inputTokens: 10, outputTokens: 5, costUsd: 0.000042, latencyMs: 900, ttfbMs: 300, tokensPerSecond: 40, createdAt: new Date(now).toISOString() }],
    } });
    breakdowns.push(url.searchParams);
    const group = url.searchParams.get("group");
    const items = group === "provider"
      ? [{ id: "ep_0123456789abcdef0123456789abcdef", label: "openrouter" }, { id: "group-routing", label: null }]
      : [{ id: group === "source" ? "proxy" : "model-entity-1", label: group === "source" ? null : "One Model" }];
    return route.fulfill({ json: { group, items: items.map(item => ({ ...item, requests: 61, successful: 61, inputTokens: 700, outputTokens: 350, totalCost: 0.0042, avgLatency: 1000, avgTtfb: 300, successRate: 100 })) } });
  });
  await page.goto("/dashboard");

  // The busiest day has fifty requests: the axis reads 60, 40, 20, 0 and its gridlines sit on those marks.
  await expect(page.locator(".chart-y span")).toHaveText(["60", "40", "20", "0"]);
  expect(await page.locator(".chart-plot").evaluate(plot => getComputedStyle(plot).backgroundSize)).toMatch(/^100% 33\.33/);
  // Costs below a cent keep their figures instead of reading $0.00.
  await expect(page.locator(".stat").filter({ hasText: "Known cost" }).locator(".stat-value")).toHaveText("$0.00012");
  await expect(page.locator("#breakdown td[data-label=Cost]")).toHaveText("$0.0042");
  await expect(page.locator("#recent td[data-label=Cost]")).toHaveText("$0.000042");
  // A request that a group's routing answered names that, not a removed provider.
  await expect(page.locator("#recent")).toContainText("Routing choice");
  await expect(page.locator("#recent")).not.toContainText("Removed provider");

  // A row's name filters to it, with the exact id no screen shows.
  await page.getByLabel("Group by").selectOption("provider");
  await expect(page.locator("#breakdown td.lead")).toHaveText(["OpenRouter", "Routing choice"]);
  await page.locator("#breakdown td.lead").getByRole("button", { name: "OpenRouter" }).click();
  await expect(page.locator("#usage-entity")).toHaveValue("provider");
  await expect(page.locator("#usage-entity-id")).toHaveValue("ep_0123456789abcdef0123456789abcdef");
  await expect.poll(() => breakdowns.some(params => params.get("provider") === "ep_0123456789abcdef0123456789abcdef")).toBe(true);
  await page.getByLabel("Group by").selectOption("source");
  await page.locator("#breakdown td.lead").getByRole("button", { name: "App", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Source", exact: true })).toHaveValue("proxy");
  await expect(page.getByRole("button", { name: "Clear filters" })).toBeVisible();
});
