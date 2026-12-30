import { expect, test, type Page, type Route } from "@playwright/test";

async function mockProviderSignIn(page: Page) {
  let connected = false;
  let statusChecks = 0;
  let loginBody: unknown = null;

  await page.addInitScript(() => {
    localStorage.setItem("pointer_token", "fixture-jwt");
  });

  await page.route("**/api/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const json = (body: unknown) => route.fulfill({ json: body });

    if (url.pathname === "/api/auth/me") {
      return json({ id: "admin", email: "admin@example.test", name: "Admin", role: "admin" });
    }
    if (url.pathname === "/api/connections/provider-presets") {
      return json({ providers: [
        { id: "orcarouter-oauth", label: "OrcaRouter - Auth", adapter: "openai-chat", baseUrl: "", auth: "oauth", oauthProvider: "orcarouter-oauth" },
        { id: "openrouter", label: "OpenRouter", adapter: "openai-chat", baseUrl: "https://openrouter.example.test/v1", auth: "key" },
      ] });
    }
    if (url.pathname === "/api/connections/oauth/providers") return json({ providers: ["orcarouter-oauth"] });
    if (url.pathname === "/api/connections/providers" && request.method() === "GET") {
      return json(connected
        ? [{ name: "orcarouter-oauth", adapter: "openai-chat", baseUrl: "", hasApiKey: false, authMode: "oauth", disabled: false, connection: { setup: true, label: "Connected" } }]
        : []);
    }
    if (url.pathname === "/api/connections/models") {
      return json(connected ? [{ provider: "orcarouter-oauth", id: "orca-chat", namespaced: "orcarouter-oauth/orca-chat", displayName: "Orca Chat" }] : []);
    }
    if (url.pathname === "/api/connections/oauth/login" && request.method() === "POST") {
      loginBody = request.postDataJSON();
      return json({ url: "https://accounts.example.test/device?code=ABCD-EFGH", deviceCode: "ABCD-EFGH" });
    }
    if (url.pathname === "/api/connections/oauth/status") {
      statusChecks += 1;
      if (statusChecks >= 2) connected = true;
      return json({ done: connected });
    }
    if (url.pathname === "/api/connections/oauth/login/cancel") return json({ ok: true });
    if (url.pathname === "/api/connections/sync" && request.method() === "POST") return json({ connections: 1, models: 1 });
    if (url.pathname === "/api/connections/oauth/accounts") {
      return json({ accounts: connected ? [{ id: "orca-account", email: "owner@example.test", hasCredential: true }] : [] });
    }
    if (url.pathname === "/api/connections/pool/settings") return json({ kind: "oauth", supported: [], strategy: "quota" });
    if (url.pathname === "/api/connections/provider-quotas") return json({ reports: [] });
    if (url.pathname === "/api/connections/usage") return json({ providers: [] });

    return route.fulfill({
      status: 404,
      json: { error: `Unhandled fixture route: ${request.method()} ${url.pathname}` },
    });
  });

  return {
    loginBody: () => loginBody,
    statusChecks: () => statusChecks,
  };
}

test("connects a provider by signing in, without collecting a key", async ({
  page,
}) => {
  const fixture = await mockProviderSignIn(page);

  await page.goto("/providers");
  const subscriptions = page.getByRole("region", { name: "Sign in with your account" });
  await subscriptions.getByRole("link", { name: /OrcaRouter/ }).click();
  await expect(page).toHaveURL(/\/providers\/orcarouter-oauth$/);

  await expect(page.getByLabel(/API key/)).toHaveCount(0);
  await page.getByRole("button", { name: "Connect account", exact: true }).click();
  expect(fixture.loginBody()).toEqual({ provider: "orcarouter-oauth", addAccount: true, openBrowser: false });

  await expect(page.getByText("ABCD-EFGH", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open sign-in page" })).toHaveAttribute(
    "href",
    "https://accounts.example.test/device?code=ABCD-EFGH",
  );
  await expect(page.getByRole("status").filter({ hasText: "Finish signing in with the provider." })).toBeVisible();

  await expect(page.getByText("ABCD-EFGH", { exact: true })).not.toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("status").filter({ hasText: "OrcaRouter is connected" })).toBeVisible();
  await expect(page.getByText("Connected", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Accounts" })).toContainText("owner@example.test");
  await expect(page.getByText("Orca Chat")).toBeVisible();
  expect(fixture.statusChecks()).toBeGreaterThanOrEqual(2);
  await expect(page.getByText(/access-token|refresh-token|fixture-jwt/)).toHaveCount(0);

  await page.screenshot({
    path: "test-results/provider-oauth-connected.png",
    fullPage: true,
  });
});

test("an account that needs signing in again signs in again at once", async ({
  page,
}) => {
  let loginBody: unknown = null;
  await page.addInitScript(() => {
    localStorage.setItem("pointer_token", "fixture-jwt");
  });
  await page.route("**/api/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    const json = (body: unknown) => route.fulfill({ json: body });
    if (url.pathname === "/api/auth/me") return json({ id: "admin", email: "admin@example.test", name: "Admin", role: "admin" });
    if (url.pathname === "/api/connections/provider-presets") {
      return json({ providers: [
        { id: "orcarouter-oauth", label: "OrcaRouter - Auth", adapter: "openai-chat", baseUrl: "", auth: "oauth", oauthProvider: "orcarouter-oauth" },
      ] });
    }
    if (url.pathname === "/api/connections/oauth/providers") return json({ providers: ["orcarouter-oauth"] });
    if (url.pathname === "/api/connections/providers" && request.method() === "GET") {
      return json([{ name: "orcarouter-oauth", adapter: "openai-chat", baseUrl: "", hasApiKey: false, authMode: "oauth", disabled: false }]);
    }
    if (url.pathname === "/api/connections/models") return json([]);
    if (url.pathname === "/api/connections/oauth/accounts") {
      return json({ accounts: [{ id: "orca-account", email: "spare@example.test", hasCredential: true, needsReauth: true }] });
    }
    if (url.pathname === "/api/connections/oauth/login" && request.method() === "POST") {
      loginBody = request.postDataJSON();
      return json({ url: "https://accounts.example.test/o/oauth2/auth?x=1" });
    }
    if (url.pathname === "/api/connections/oauth/status") return json({ done: false });
    if (url.pathname === "/api/connections/pool/settings") return json({ kind: "oauth", supported: [], strategy: "quota" });
    if (url.pathname === "/api/connections/provider-quotas") return json({ reports: [] });
    if (url.pathname === "/api/connections/usage") return json({ providers: [] });
    return route.fulfill({ status: 404, json: { error: `Unhandled fixture route: ${request.method()} ${url.pathname}` } });
  });

  await page.goto("/providers/orcarouter-oauth");
  const accounts = page.getByRole("region", { name: "Accounts" });
  await expect(accounts).toContainText("spare@example.test");
  await expect(page.getByRole("note")).toHaveCount(0);
  await accounts.getByRole("button", { name: "Sign in again" }).first().click();
  await expect.poll(() => loginBody).toEqual({ provider: "orcarouter-oauth", accountId: "orca-account", reauth: true, addAccount: true, openBrowser: false });
});

test("with no sign-in offered, the list has no sign-in group", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("pointer_token", "fixture-jwt");
  });
  await page.route("**/api/**", async (route: Route) => {
    const url = new URL(route.request().url());
    const json = (body: unknown) => route.fulfill({ json: body });
    if (url.pathname === "/api/auth/me") return json({ id: "admin", email: "admin@example.test", name: "Admin", role: "admin" });
    if (url.pathname === "/api/connections/provider-presets") {
      return json({ providers: [
        { id: "openrouter", label: "OpenRouter", adapter: "openai-chat", baseUrl: "https://openrouter.example.test/v1", auth: "key" },
        { id: "ollama", label: "Ollama (local)", adapter: "openai-chat", baseUrl: "http://127.0.0.1:11434/v1", auth: "local" },
      ] });
    }
    if (url.pathname === "/api/connections/oauth/providers") return json({ providers: [] });
    if (url.pathname === "/api/connections/providers" || url.pathname === "/api/connections/models") return json([]);
    return route.fulfill({ status: 404, json: { error: `Unhandled fixture route: ${url.pathname}` } });
  });
  await page.goto("/providers");
  await expect(page.getByRole("region", { name: "Connect with an API key" })).toContainText("OpenRouter");
  await expect(page.getByRole("region", { name: "On your network" })).toContainText("Ollama");
  await expect(page.getByRole("region", { name: "Sign in with your account" })).toHaveCount(0);
});
