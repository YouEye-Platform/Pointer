import { expect, test, type Page } from "@playwright/test";

const stats = { days: 30, sample: { requests: 0, confidence: "low" }, totals: {}, latency: {}, ttfb: {}, throughput: {}, daily: [], recent: [] };
const key = { id: "key-1", name: "Its key", keyPreview: "ptr_1…9", instanceId: "inst-1", requestCount: 3, revoked: false, allowedModels: ["*"], fallbackProviderId: null, lastUsed: null, createdAt: "2026-01-01T00:00:00.000Z" };
const groupEntries = [
  { id: "e-2", modelId: "picture-maker", providerId: "p1", providerName: "openrouter", alias: null, position: 1, enabled: true, kinds: ["image"] },
  { id: "e-1", modelId: "writer", providerId: "p1", providerName: "openrouter", alias: null, position: 0, enabled: true, kinds: ["chat"] },
  { id: "e-3", modelId: "reader", providerId: "p1", providerName: "openrouter", alias: null, position: 2, enabled: false, kinds: ["speech"] },
];
const app = (managed: boolean) => ({ id: "inst-1", name: "Notes", color: "#3366ff", icon: "", modelGroupId: "g1", models: [], groupEntries, keys: [key],
  managedApplication: managed ? { externalInstallationId: "x-1", appId: "notes", displayName: "Notes", state: "active" } : null });

/** Answers GETs from `routes`; other requests are kept in `window.sent` and answered from "METHOD path", else with {}. */
async function open(page: Page, path: string, routes: Record<string, unknown>) {
  await page.goto("/");
  const settings = page.locator("#pointer-settings");
  await expect(settings.getByRole("heading", { name: "Providers", exact: true })).toBeVisible();
  await page.evaluate(([path, routes]) => {
    const fixture = window as any;
    fixture.sent = [];
    fixture.fixtureRoutes = routes;
    fixture.fixtureRespond = async (target: string, init: RequestInit) => {
      const url = new URL(target, location.origin), method = init.method ?? "GET";
      if (method !== "GET") {
        fixture.sent.push({ method, path: url.pathname, body: init.body ? JSON.parse(String(init.body)) : null });
        return Response.json(fixture.fixtureRoutes[`${method} ${url.pathname}`] ?? {});
      }
      const key = url.pathname === "/api/catalog" ? `/api/catalog?kind=${url.searchParams.get("kind") ?? ""}` : url.pathname;
      if (Object.hasOwn(fixture.fixtureRoutes, key)) return Response.json(fixture.fixtureRoutes[key]);
    };
    fixture.pointerSettings.navigate(path);
  }, [path, routes] as const);
  return settings;
}
const sent = (page: Page) => page.evaluate(() => (window as any).sent);

const appRoutes = (managed: boolean) => ({
  "/api/instances": [app(managed)], "/api/instances/inst-1": app(managed), "/api/groups": [{ id: "g1", name: "Everyday" }], "/api/stats/instance/inst-1": stats,
  "/api/stats/key/key-1": stats, "/api/keys/key-1": key, "/api/provider-accounts": [], "/api/connections/provider-presets": { providers: [{ id: "openrouter", label: "OpenRouter" }] },
  "POST /api/keys": { key: "ptr_only_shown_once" },
});

test("an app YouEye connected is only shown, with the way to its settings", async ({ page }) => {
  const settings = await open(page, "/instances", appRoutes(true));
  await expect(settings.getByText("Connected by YouEye")).toBeVisible();
  await expect(settings.getByRole("button", { name: "Delete Notes" })).toHaveCount(0);
  await settings.getByRole("link", { name: "Open Notes" }).click();
  await expect(settings.getByRole("heading", { name: "Notes", exact: true })).toBeVisible();
  await expect(settings.getByRole("link", { name: "Open the app's settings" })).toHaveAttribute("href", "/settings/apps/notes");
  for (const name of ["Save settings", "Add model", "New key", "Revoke"]) await expect(settings.getByRole("button", { name, exact: true })).toHaveCount(0);
  await expect(settings.getByRole("textbox")).toHaveCount(0);
  await settings.getByRole("link", { name: "Details" }).click();
  await expect(settings.getByLabel("Allowed model patterns")).toBeDisabled();
  await expect(settings.getByRole("button", { name: /Save policy|Revoke key/ })).toHaveCount(0);
  await expect(settings.getByRole("link", { name: "Open the app's settings" })).toBeVisible();
  expect(await sent(page)).toEqual([]);
});

test("an app's own page jumps to its keys, and a new key comes with the address and what it can do", async ({ page }) => {
  const settings = await open(page, "/instances/inst-1", appRoutes(false));
  // The group's models are listed by type, in the group's order.
  await expect(settings.locator(".job-models h3")).toHaveText(["Chat", "Images", "Speech to text"]);
  await page.setViewportSize({ width: 390, height: 500 });
  await settings.getByRole("button", { name: "API keys", exact: true }).click();
  await expect(settings.getByRole("heading", { name: "API keys", exact: true })).toBeInViewport();
  await settings.getByRole("button", { name: "New key", exact: true }).click();
  const dialog = settings.getByRole("dialog");
  // A model that is switched off gives the key nothing.
  await expect(dialog).toContainText("The key can use: Chat and Images.");
  await dialog.getByLabel("Name", { exact: true }).fill("Editor");
  await dialog.getByRole("button", { name: "Create key" }).click();
  await expect(dialog.getByRole("group", { name: "Address" })).toContainText(new URL("/v1", page.url()).href);
  await expect(dialog.getByRole("group", { name: "API key" })).toContainText("ptr_only_shown_once");
  await expect(dialog).toContainText("The key can use: Chat and Images.");
});

const account = { id: "a1", providerId: "p1", servedKinds: ["chat", "image"], models: [
  { providerModelKey: "k-writer", rawModelId: "writer-1", name: "Writer One", kinds: ["chat"], kindsCorrected: false },
  { providerModelKey: "k-picture", rawModelId: "picture-1", name: "Picture One", kinds: ["image"], kindsCorrected: false },
  { providerModelKey: "k-clip", rawModelId: "clip-1", name: "Clip One", kinds: ["video"], kindsCorrected: false },
] };
const providerRoutes = (state?: string) => ({
  "/api/connections/provider-presets": { providers: [{ id: "openrouter", label: "OpenRouter", adapter: "openai", baseUrl: "https://provider.example.test/v1", auth: "key", dashboardUrl: "https://provider.example.test/keys" }] },
  "/api/connections/providers": [{ name: "openrouter", adapter: "openai", baseUrl: "https://provider.example.test/v1", hasApiKey: true, disabled: false, ...(state ? { keyState: state } : {}) }],
  "/api/connections/oauth/providers": { providers: [] }, "/api/connections/models": [{ provider: "openrouter", id: "writer-1", namespaced: "openrouter/writer-1", displayName: "Writer One" }],
  "/api/connections/providers/keys": { keys: [{ id: "k1", label: "Household" }] }, "/api/connections/pool/settings": { kind: "key", supported: [] }, "/api/connections/usage": { providers: [] }, "/api/connections/provider-quotas": { reports: [] },
  "/api/provider-accounts": [{ id: "a1", providerId: "p1", providerName: "openrouter", engineProvider: "openrouter", status: "active" }], "/api/provider-accounts/a1": account,
});

test("a provider's models are listed by type, one it cannot be used for says why, and a wrong type is put right", async ({ page }) => {
  const settings = await open(page, "/providers/openrouter", providerRoutes());
  await expect(settings.locator(".model-type h3")).toHaveText([/^Chat/, /^Images/, /^Video/]);
  await expect(settings.getByRole("region", { name: /^Video/ })).toContainText("Not usable here: YouEye AI can use this connection only for Chat, Images.");
  await expect(settings.getByRole("region", { name: /^Images/ })).not.toContainText("Not usable here");
  await settings.getByRole("button", { name: "Change the type of Clip One" }).click();
  const dialog = settings.getByRole("dialog");
  await dialog.getByLabel("Type", { exact: true }).selectOption("image");
  await dialog.getByLabel("Chat", { exact: true }).check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(await sent(page)).toContainEqual({ method: "PUT", path: "/api/provider-accounts/a1/model-kinds", body: { providerModelKey: "k-clip", kinds: ["image", "chat"] } });
});

for (const [state, title, word] of [["refused", "OpenRouter refuses its key", "Key refused"], ["no_credit", "OpenRouter is out of credit", "Out of credit"]] as const)
  test(`a provider that answered "${word}" is not called connected`, async ({ page }) => {
    const settings = await open(page, "/providers/openrouter", providerRoutes(state));
    await expect(settings.getByRole("heading", { name: title })).toBeVisible();
    await expect(settings.getByText(word, { exact: true })).toBeVisible();
    await expect(settings.getByText("Connected", { exact: true })).toHaveCount(0);
    if (state === "no_credit") await expect(settings.getByRole("link", { name: "Open the provider's website" })).toHaveAttribute("href", "https://provider.example.test/keys");
  });

test("defaults: an empty job gets a model made for it, and a chosen one goes first", async ({ page }) => {
  const model = (id: string, raw: string, name: string) => ({ id, slug: id, name, providers: [{ providerModelKey: raw, providerId: "p1", rawModelId: raw, accounts: [{ id: "a1", nickname: null }] }] });
  const group = { id: "g1", name: "Everyday", isDefault: true, entries: [{ id: "e-old", modelName: "Old Writer", catalogEntityId: "old", providerModelKey: "k-old", providerAccountId: "a9", enabled: true, position: 0, kinds: ["chat"] }] };
  const settings = await open(page, "/providers/openrouter", { ...providerRoutes(), "/api/groups/default": group, "/api/groups/g1": group,
    "/api/catalog?kind=chat": { items: [model("writer", "k-writer", "Writer One")] }, "/api/catalog?kind=image": { items: [model("picture", "k-picture", "Picture One")] } });
  await settings.getByRole("button", { name: "Choose defaults" }).click();
  const dialog = settings.getByRole("dialog");
  await expect(dialog.getByLabel("Chat", { exact: true })).toHaveValue("");
  await expect(dialog.getByLabel("Images", { exact: true })).toHaveValue("k-picture");
  await dialog.getByRole("button", { name: "Save defaults" }).click();
  await expect(dialog).toHaveCount(0);
  expect((await sent(page)).filter((row: { path: string }) => row.path.startsWith("/api/groups")))
    .toEqual([{ method: "POST", path: "/api/groups/g1/entries", body: { catalogEntityId: "picture", providerModelKey: "k-picture", providerAccountId: "a1", kind: "image" } }]);
  await expect(settings.getByRole("status").filter({ hasText: "1 default saved in Everyday." })).toBeVisible();
});
