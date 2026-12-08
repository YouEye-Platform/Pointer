import { expect, test } from "@playwright/test";

// One instance with a direct model saved before, and the person's providers: those the engine found (one a
// preset knows, one an endpoint the owner named), one added from Pointer's own provider definitions, and two
// custom OpenAI-compatible endpoints with their own addresses (plus a third that is switched off).
test("an instance's direct model is added from the person's providers, chosen by name", async ({ page }) => {
  await page.goto("/");
  const settings = page.locator("#pointer-settings");
  await expect(settings.getByRole("heading", { name: "Providers", exact: true })).toBeVisible();
  await page.evaluate(() => {
    const fixture = window as any;
    fixture.added = [];
    const stats = { days: 30, sample: { requests: 0, confidence: "low" }, totals: { requests: 0, successful: 0, errors: 0, successRate: null, totalCost: null, knownCostSamples: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0 }, latency: { samples: 0, p50: null, p95: null, p99: null, avg: null }, ttfb: { samples: 0, p50: null, p95: null }, throughput: { samples: 0, avg: null, p50: null }, daily: [], recent: [] };
    fixture.fixtureRespond = async (path: string, init: RequestInit) => {
      const url = new URL(path, location.origin);
      if (url.pathname === "/api/instances/inst-1" && (init.method ?? "GET") === "GET") return Response.json({
        id: "inst-1", name: "Notes", color: "#3366ff", icon: "", modelGroupId: null, groupEntries: [], keys: [],
        models: [
          { id: "m-1", modelId: "gpt-5-mini", providerId: "ep_router", providerName: "openrouter", providerAccountId: null, providerAccountName: null, alias: null, priority: 0, enabled: true, source: "custom" },
          { id: "m-0", modelId: "qwen3-32b", providerId: "custom-openai-compatible", providerName: "Custom OpenAI-compatible Endpoint", providerAccountId: "pa_home", providerAccountName: "Home GPU", alias: null, priority: 0, enabled: true, source: "custom" },
        ],
      });
      if (url.pathname === "/api/instances/inst-1/models" && init.method === "POST") { fixture.added.push(JSON.parse(String(init.body))); return Response.json({ id: "m-2" }, { status: 201 }); }
      if (url.pathname === "/api/stats/instance/inst-1") return Response.json(stats);
      if (url.pathname === "/api/connections/provider-presets") return Response.json({ providers: [{ id: "openrouter", label: "OpenRouter" }, { id: "anthropic-apikey", label: "Anthropic (API key)" }] });
      const fixed = { mode: "fixed" }, required = { mode: "required" };
      if (url.pathname === "/api/provider-accounts") return Response.json([
        { id: "pa_1", providerId: "ep_router", providerName: "openrouter", isBuiltin: false, status: "active", displayName: "openrouter · pa_1", endpoint: fixed },
        { id: "pa_2", providerId: "ep_lab", providerName: "lab-gpu", isBuiltin: false, status: "active", displayName: "lab-gpu · pa_2", endpoint: fixed },
        { id: "pa_3", providerId: "xai", providerName: "xAI", isBuiltin: true, status: "active", displayName: "xAI · pa_3", endpoint: fixed },
        { id: "pa_4", providerId: "ep_anthropic", providerName: "anthropic-apikey", isBuiltin: false, status: "active", displayName: "anthropic-apikey · pa_4", endpoint: fixed },
        { id: "pa_5", providerId: "ep_router", providerName: "openrouter", isBuiltin: false, status: "active", displayName: "openrouter · pa_5", endpoint: fixed },
        { id: "pa_home", providerId: "custom-openai-compatible", providerName: "Custom OpenAI-compatible Endpoint", isBuiltin: true, status: "active", displayName: "Home GPU", endpoint: required },
        { id: "pa_work", providerId: "custom-openai-compatible", providerName: "Custom OpenAI-compatible Endpoint", isBuiltin: true, status: "active", displayName: "Work server", endpoint: required },
        { id: "pa_off", providerId: "custom-openai-compatible", providerName: "Custom OpenAI-compatible Endpoint", isBuiltin: true, status: "disabled", displayName: "Old box", endpoint: required },
      ]);
    };
    fixture.pointerSettings.navigate("/instances/inst-1");
  });
  await expect(settings.getByRole("heading", { name: "Notes", exact: true })).toBeVisible();
  // The models saved before read by their provider's name, or for a custom endpoint by the name the person gave it.
  const saved = settings.locator(".entry-main");
  await expect(saved.filter({ hasText: "gpt-5-mini" }).locator(".entry-provider")).toContainText("OpenRouter");
  await expect(saved.filter({ hasText: "qwen3-32b" }).locator(".entry-provider")).toContainText("Home GPU");
  await expect(saved.filter({ hasText: "qwen3-32b" }).locator(".entry-provider")).not.toContainText("Custom");
  const provider = settings.getByLabel("Provider", { exact: true });
  await expect(provider.locator("optgroup")).toHaveCount(2);
  const options = await provider.locator("optgroup").evaluateAll(groups => groups.map(group => ({
    group: group.getAttribute("label"),
    options: Array.from(group.querySelectorAll("option"), option => [option.textContent, option.getAttribute("value")]),
  })));
  expect(options).toEqual([
    { group: "Providers", options: [["Anthropic", "ep_anthropic"], ["OpenRouter", "ep_router"], ["xAI", "xai"]] },
    { group: "Custom endpoints", options: [["Home GPU", "custom-openai-compatible\u0000pa_home"], ["lab-gpu", "ep_lab"], ["Work server", "custom-openai-compatible\u0000pa_work"]] },
  ]);
  await settings.getByLabel("Canonical or raw model ID").fill("grok-4");
  await provider.selectOption({ label: "xAI" });
  await settings.getByRole("button", { name: "Add model", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).added)).toEqual([{ modelId: "grok-4", providerId: "xai", source: "custom" }]);
  // A custom endpoint's model carries its account, whose address serves it.
  await settings.getByLabel("Canonical or raw model ID").fill("qwen3-coder");
  await provider.selectOption({ label: "Work server" });
  await settings.getByRole("button", { name: "Add model", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).added.at(-1))).toEqual({ modelId: "qwen3-coder", providerId: "custom-openai-compatible", providerAccountId: "pa_work", source: "custom" });
});

test("with no provider added yet, the page points to adding one instead of a free-text id", async ({ page }) => {
  await page.goto("/");
  const settings = page.locator("#pointer-settings");
  await expect(settings.getByRole("heading", { name: "Providers", exact: true })).toBeVisible();
  await page.evaluate(() => {
    const fixture = window as any;
    fixture.fixtureRespond = async (path: string) => {
      const url = new URL(path, location.origin);
      if (url.pathname === "/api/instances/inst-1") return Response.json({ id: "inst-1", name: "Notes", color: "#3366ff", icon: "", modelGroupId: null, groupEntries: [], keys: [], models: [] });
      if (url.pathname === "/api/stats/instance/inst-1") return Response.json({ days: 30, sample: { requests: 0, confidence: "low" }, totals: {}, latency: {}, ttfb: {}, throughput: {}, daily: [], recent: [] });
      if (url.pathname === "/api/provider-accounts") return Response.json([]);
    };
    fixture.pointerSettings.navigate("/instances/inst-1");
  });
  await expect(settings.getByRole("heading", { name: "Notes", exact: true })).toBeVisible();
  await expect(settings.getByLabel("Provider", { exact: true })).toBeDisabled();
  await expect(settings.getByRole("button", { name: "Add model", exact: true })).toBeDisabled();
  await expect(settings.getByRole("link", { name: "Add your first provider", exact: true })).toBeVisible();
});
