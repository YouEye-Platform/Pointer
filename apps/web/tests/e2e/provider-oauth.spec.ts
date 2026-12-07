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
        { id: "xai", label: "Grok", adapter: "openai-responses", baseUrl: "", auth: "oauth", oauthProvider: "xai" },
        { id: "openrouter", label: "OpenRouter", adapter: "openai-chat", baseUrl: "https://openrouter.example.test/v1", auth: "key" },
      ] });
    }
    if (url.pathname === "/api/connections/oauth/providers") return json({ providers: ["xai"] });
    if (url.pathname === "/api/connections/providers" && request.method() === "GET") {
      return json(connected
        ? [{ name: "xai", adapter: "openai-responses", baseUrl: "", hasApiKey: false, authMode: "oauth", disabled: false, connection: { setup: true, label: "Connected" } }]
        : []);
    }
    if (url.pathname === "/api/connections/models") {
      return json(connected ? [{ provider: "xai", id: "grok-code", namespaced: "xai/grok-code", displayName: "Grok Code" }] : []);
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
      return json({ accounts: connected ? [{ id: "grok-account", email: "owner@example.test", plan: "GrokPro", hasCredential: true }] : [] });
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

test("adds and connects a subscription by signing in, without collecting a key", async ({
  page,
}) => {
  const fixture = await mockProviderSignIn(page);

  await page.goto("/providers");
  const subscriptions = page.getByRole("region", { name: "Sign in with your account" });
  await subscriptions.getByRole("link", { name: /Grok/ }).click();
  await expect(page).toHaveURL(/\/providers\/xai$/);

  await expect(page.getByLabel(/API key/)).toHaveCount(0);
  await page.getByRole("button", { name: "Connect account", exact: true }).click();
  expect(fixture.loginBody()).toEqual({ provider: "xai", addAccount: true, openBrowser: false });

  await expect(page.getByText("ABCD-EFGH", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Open sign-in page" })).toHaveAttribute(
    "href",
    "https://accounts.example.test/device?code=ABCD-EFGH",
  );
  await expect(page.getByRole("status").filter({ hasText: "Finish signing in with the provider." })).toBeVisible();

  await expect(page.getByText("ABCD-EFGH", { exact: true })).not.toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("status").filter({ hasText: "Models refreshed" })).toBeVisible();
  await expect(page.getByText("Connected", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Accounts" })).toContainText("owner@example.test");
  await expect(page.getByText("Grok Code")).toBeVisible();
  expect(fixture.statusChecks()).toBeGreaterThanOrEqual(2);
  await expect(page.getByText(/access-token|refresh-token|fixture-jwt/)).toHaveCount(0);

  await page.screenshot({
    path: "test-results/provider-oauth-connected.png",
    fullPage: true,
  });
});

test("an Antigravity account that needs signing in again shows the warning to tick, without opening anything", async ({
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
        { id: "google-antigravity", label: "Google Antigravity", adapter: "openai-responses", baseUrl: "", auth: "oauth", oauthProvider: "google-antigravity" },
      ] });
    }
    if (url.pathname === "/api/connections/oauth/providers") return json({ providers: ["google-antigravity"] });
    if (url.pathname === "/api/connections/providers" && request.method() === "GET") {
      return json([{ name: "google-antigravity", adapter: "openai-responses", baseUrl: "", hasApiKey: false, authMode: "oauth", disabled: false, connection: { setup: true, label: "Sign-in required" } }]);
    }
    if (url.pathname === "/api/connections/models") return json([]);
    if (url.pathname === "/api/connections/oauth/accounts") {
      return json({ accounts: [{ id: "ag-account", email: "spare@example.test", hasCredential: true, needsReauth: true }] });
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

  await page.goto("/providers/google-antigravity");
  const accounts = page.getByRole("region", { name: "Accounts" });
  await expect(accounts).toContainText("spare@example.test");
  const warning = accounts.getByRole("note").filter({ hasText: "Google may disable a Google account" });
  await expect(warning).toBeVisible();
  // "Add another account" stays closed: the warning is not only in there.
  await expect(accounts.locator("details.add-another")).not.toHaveAttribute("open", "");

  await accounts.getByRole("button", { name: "Sign in again" }).first().click();
  await expect(page.getByRole("alert").filter({ hasText: "Read the warning about Google Antigravity" })).toBeVisible();
  expect(loginBody).toBeNull();

  await warning.getByLabel("I understand that Google may disable this account").check();
  await accounts.getByRole("button", { name: "Sign in again" }).first().click();
  await expect.poll(() => loginBody).toMatchObject({ provider: "google-antigravity", accountId: "ag-account", reauth: true, acknowledgeAntigravityRisk: true });
});
