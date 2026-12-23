import { expect, test, type Page } from "@playwright/test";

/** Three providers apps in the Market bring (one running, one stopped, one the person paused) beside a Custom one. */
const providers = [
  { name: "app-ollama", adapter: "openai-chat", baseUrl: "http://10.20.0.5:11434/v1", hasApiKey: false, disabled: false,
    app: { name: "Ollama", icon: "/fixture-icons/ollama.png", state: "running", paused: false } },
  { name: "app-localai", adapter: "openai-chat", baseUrl: "http://10.20.0.6:8080/v1", hasApiKey: false, disabled: true,
    app: { name: "LocalAI", state: "stopped", paused: false } },
  { name: "app-litellm", adapter: "openai-chat", baseUrl: "http://10.20.0.7:4000/v1", hasApiKey: true, disabled: true,
    app: { name: "LiteLLM", state: "running", paused: true } },
  { name: "lab", adapter: "openai-chat", baseUrl: "http://lab:4000/v1", hasApiKey: false, disabled: false },
];

async function fixture(page: Page) {
  const patches: Array<{ name: string | null; body: unknown }> = [];
  await page.addInitScript(() => localStorage.setItem("pointer_token", "fixture-only-jwt"));
  await page.route("**/fixture-icons/**", route => route.fulfill({ status: 200, contentType: "image/svg+xml",
    body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="#2a6"/></svg>' }));
  await page.route("**/api/**", async route => {
    const url = new URL(route.request().url());
    const json = (body: unknown) => route.fulfill({ json: body });
    const path = url.pathname;
    if (path === "/api/auth/me") return json({ id: "fixture", email: "fixture@example.test", name: "Preview operator", role: "user" });
    if (path === "/api/connections/provider-presets") return json({ providers: [{ id: "custom", label: "Custom provider", adapter: "openai-chat", baseUrl: "", auth: "key" }] });
    if (path === "/api/connections/oauth/providers") return json({ providers: [] });
    if (path === "/api/connections/providers") {
      if (route.request().method() === "PATCH") { patches.push({ name: url.searchParams.get("name"), body: route.request().postDataJSON() }); return json({ ok: true }); }
      return json(providers);
    }
    if (path === "/api/connections/models") return json([{ provider: "app-ollama", id: "qwen3:0.6b", namespaced: "app-ollama/qwen3:0.6b" }]);
    if (path === "/api/connections/sync") return json({ connections: 4, models: 1 });
    if (path === "/api/connections/usage") return json({ providers: [] });
    if (path === "/api/connections/providers/keys") return json({ keys: [] });
    if (path === "/api/connections/provider-quotas") return json({ reports: [] });
    if (path === "/api/connections/pool/settings") return json({ kind: "key", supported: [] });
    return route.fulfill({ status: 404, json: { error: "Unexpected fixture operation" } });
  });
  return { patches };
}

test("an app's provider is listed with its app, can be paused but not edited or removed, and says when the app is stopped", async ({ page }) => {
  const { patches } = await fixture(page);
  await page.goto("/providers");
  const rows = page.getByRole("main").getByRole("listitem");
  const ollama = rows.filter({ hasText: "Ollama" });
  await expect(ollama).toContainText("From the Ollama app");
  await expect(ollama).toContainText("Connected");
  await expect(ollama.locator('[data-icon-kind="app"] img')).toHaveAttribute("src", /fixture-icons\/ollama\.png/);
  await expect(rows.filter({ hasText: "LocalAI" })).toContainText("The app is stopped");
  await expect(rows.filter({ hasText: "LocalAI" }).locator('[data-icon-kind="generic"]')).toHaveCount(1);
  await expect(rows.filter({ hasText: "LiteLLM" })).toContainText("Disabled");
  // A stopped app is not a fix for the person: no "needs attention" banner.
  await expect(page.getByText(/needs attention/)).toHaveCount(0);
  await page.screenshot({ path: "test-results/pointer-app-providers-desktop.png", fullPage: true });

  // Running: Pause stays; no keys to add, no per-model settings, no "Save as a file"; removal is the Market's.
  await ollama.getByRole("link").click();
  await expect(page).toHaveURL(/\/providers\/app-ollama$/);
  await expect(page.getByRole("heading", { name: "Ollama", level: 1 })).toBeVisible();
  await expect(page.locator('[data-icon-kind="app"] img')).toHaveAttribute("src", "/fixture-icons/ollama.png");
  await expect(page.getByText("Remove the app in the Market to remove it.")).toBeVisible();
  await expect(page.getByText("qwen3:0.6b").first()).toBeVisible();
  for (const absent of [/Add another key/, /API key/, /Advanced/, /Save as a file/, /Remove/])
    await expect(page.getByRole("button", { name: absent })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Advanced" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Keys" })).toHaveCount(0);
  await page.getByRole("button", { name: "Pause provider" }).click();
  await expect.poll(() => patches).toEqual([{ name: "app-ollama", body: { disabled: true } }]);

  // Stopped: said so, and its models are not offered.
  await page.goto("/providers/app-localai");
  await expect(page.getByText("The app is stopped").first()).toBeVisible();
  await expect(page.getByRole("main").locator('[data-icon-kind="generic"]')).toHaveCount(1);
  await expect(page.getByText("Its models are unavailable until the app runs again.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Models" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Pause provider" })).toBeVisible();

  // Paused by the person: Resume.
  await page.goto("/providers/app-litellm");
  await page.getByRole("button", { name: "Resume provider" }).click();
  await expect.poll(() => patches.at(-1)).toEqual({ name: "app-litellm", body: { disabled: false } });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/providers/app-ollama");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "test-results/pointer-app-provider-phone.png", fullPage: true });
});
