import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { parseProviderFile, toEngineProvider } from "@pointer/contracts/provider-file";

const presets = [
  { id: "custom", label: "Custom provider", adapter: "openai-chat", baseUrl: "", auth: "key" },
  { id: "opencode-go", label: "OpenCode Go", adapter: "openai-chat", baseUrl: "https://provider.example.test/v1", auth: "key" },
];

const goodFile = `schema: youeye.ai-provider.v1
providers:
  - id: litellm
    name: LiteLLM at home
    base_url: http://litellm:4000/v1
    key: sk-fixture-file-key
    models: [gpt-mini, claude-haiku]
  - id: ollama
    base_url: http://ollama:11434/v1
`;
const refusedFile = `schema: youeye.ai-provider.v1
providers:
  - base_url: https://models.example.test/v1
    defualt_model: x
`;

/** The management API as a box serves it: one provider from an earlier file (custom-ollama) with a key. The file is
 *  read with the same parser and translation the server's route uses. */
async function fixture(page: Page) {
  const posted: Array<{ name: string; provider: Record<string, unknown> }> = [];
  const saved: Array<{ name: string; withKey: boolean }> = [];
  let syncs = 0;
  await page.addInitScript(() => localStorage.setItem("pointer_token", "fixture-only-jwt"));
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname;
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    if (path === "/api/auth/me") return json({ id: "fixture", email: "fixture@example.test", name: "Preview operator", role: "user" });
    if (path === "/api/connections/provider-presets") return json({ providers: presets });
    if (path === "/api/connections/oauth/providers") return json({ providers: [] });
    if (path === "/api/connections/providers") {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON();
        if (body.name === "custom-ollama") return json({ error: "fixture refusal" }, 400);
        posted.push(body); return json({ success: true });
      }
      return json([{ name: "custom-ollama", adapter: "openai-chat", baseUrl: "http://ollama:11434/v1", hasApiKey: true, disabled: false },
        { name: "opencode-go", adapter: "openai-chat", baseUrl: "https://provider.example.test/v1", hasApiKey: true, disabled: false },
        ...posted.map(row => ({ name: row.name, adapter: row.provider.adapter, baseUrl: row.provider.baseUrl, hasApiKey: Boolean(row.provider.apiKey), disabled: false }))]);
    }
    if (path === "/api/connections/provider-file/read") {
      const result = parseProviderFile(route.request().postDataJSON().text);
      if (!result.ok) return json({ ok: false, problems: result.problems });
      return json({ ok: true, providers: result.file.providers.map(entry => ({
        name: entry.name, api: entry.api, baseUrl: entry.base_url, hasKey: Boolean(entry.key), models: entry.models ?? null,
        defaultModel: entry.default_model ?? null, privateNetwork: entry.private_network, body: toEngineProvider(entry) })) });
    }
    if (path === "/api/connections/provider-file") {
      const body = route.request().postDataJSON(); saved.push(body);
      return json({ file: `schema: youeye.ai-provider.v1\nproviders:\n  - id: ollama\n    base_url: http://ollama:11434/v1\n${body.withKey ? "    key: sk-fixture-saved\n" : ""}`, filename: "ollama.yaml" });
    }
    if (path === "/api/connections/sync") { syncs++; return json({ connections: 2, models: 3 }); }
    if (path === "/api/connections/models") return json([{ provider: "custom-ollama", id: "llama3", namespaced: "custom-ollama/llama3" }]);
    if (path === "/api/connections/providers/keys") return json({ keys: [{ id: "fixture-key", label: "Key" }] });
    if (path === "/api/connections/usage") return json({ providers: [] });
    if (path === "/api/connections/provider-quotas") return json({ reports: [] });
    if (path === "/api/connections/pool/settings") return json({ kind: "key", supported: [] });
    return route.fulfill({ status: 404, json: { error: "Unexpected fixture operation" } });
  });
  return { posted, saved, syncs: () => syncs };
}

async function openFileDialog(page: Page) {
  await page.goto("/providers");
  await page.getByRole("button", { name: "Add a provider" }).click();
  await page.getByRole("button", { name: /Add from a file/ }).click();
  return page.getByRole("dialog", { name: "Add from a file" });
}

const upload = (text: string, name = "providers.yaml") => ({ name, mimeType: "application/yaml", buffer: Buffer.from(text) });

test("Add from a file shows what a file adds, names a refused field by its path, and replaces or skips a provider that exists", async ({ page }) => {
  const api = await fixture(page);
  let dialog = await openFileDialog(page);

  // A refused file: its problem with the field's path, and nothing to add.
  await dialog.getByLabel("Provider file (.yaml, .yml or .json)").setInputFiles(upload(refusedFile, "broken.yaml"));
  const problems = dialog.getByRole("alert");
  await expect(problems).toContainText("broken.yaml can't be added");
  await expect(problems).toContainText("providers[0].defualt_model");
  await expect(problems).toContainText("This field is not part of a provider file");
  await expect(dialog.getByRole("button", { name: /^Add \d/ })).toHaveCount(0);

  // A good file: each entry with its address, API, key and models; the one that exists is skipped unless replaced.
  await dialog.getByLabel("Provider file (.yaml, .yml or .json)").setInputFiles(upload(goodFile));
  await expect(dialog.getByRole("heading", { name: "2 providers in this file" })).toBeVisible();
  const entries = dialog.getByRole("listitem");
  await expect(entries.nth(0)).toContainText("LiteLLM at home");
  await expect(entries.nth(0)).toContainText("http://litellm:4000/v1");
  await expect(entries.nth(0)).toContainText("OpenAI Chat Completions, with a key, models: gpt-mini, claude-haiku");
  await expect(entries.nth(0)).toContainText("custom-litellm");
  await expect(entries.nth(1)).toContainText("no key, models read from the server");
  await expect(entries.nth(1).getByRole("group", { name: "You already have custom-ollama." })).toBeVisible();
  await expect(entries.nth(1).getByRole("radio", { name: "Skip it" })).toBeChecked();
  await expect(entries.nth(1).getByRole("radio", { name: /Replace it/ })).toHaveAccessibleName(/Its saved key is kept\./);
  await page.screenshot({ path: "test-results/pointer-provider-file-desktop.png", fullPage: true });
  await dialog.getByRole("button", { name: "Add 1 provider" }).click();
  await expect(dialog).toHaveCount(0);
  // One provider: its own page says what it brought.
  await expect(page).toHaveURL(/\/providers\/custom-litellm$/);
  await expect(page.getByRole("status").filter({ hasText: "is connected" })).toBeVisible();
  expect(api.posted.map(row => row.name)).toEqual(["custom-litellm"]);
  expect(api.posted[0]!.provider).toMatchObject({ adapter: "openai-chat", baseUrl: "http://litellm:4000/v1", apiKey: "sk-fixture-file-key", models: ["gpt-mini", "claude-haiku"], liveModels: false });
  expect(api.syncs()).toBe(1);

  // Pasted text, the existing one replaced; a refusal on one entry keeps the dialog open with the reason beside it.
  await page.setViewportSize({ width: 390, height: 844 });
  dialog = await openFileDialog(page);
  await dialog.getByText("Paste the text instead").click();
  await dialog.getByLabel("Provider file text").fill(goodFile.replace("id: litellm", "id: litellm-two"));
  await dialog.getByRole("button", { name: "Read the text" }).click();
  await dialog.getByRole("radio", { name: /Replace it/ }).check();
  await expect(dialog.getByRole("button", { name: "Add 2 providers" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: "test-results/pointer-provider-file-phone.png", fullPage: false });
  await dialog.getByRole("button", { name: "Add 2 providers" }).click();
  await expect(dialog.getByText("Some providers could not be added. The others are saved.")).toBeVisible();
  await expect(dialog.getByRole("listitem").nth(0)).toContainText("Added");
  await expect(dialog.getByRole("listitem").nth(1)).toContainText("fixture refusal");
  expect(api.posted.map(row => row.name)).toEqual(["custom-litellm", "custom-litellm-two"]);
});

test("Save as a file downloads a Custom endpoint, with its key only when ticked", async ({ page }) => {
  const api = await fixture(page);
  await page.goto("/providers/custom-ollama");
  await page.getByRole("button", { name: "Save as a file" }).click();
  let dialog = page.getByRole("dialog", { name: "Save custom-ollama as a file" });
  await expect(dialog.getByRole("checkbox", { name: /Include the key/ })).not.toBeChecked();
  let download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Save file" }).click();
  expect((await download).suggestedFilename()).toBe("ollama.yaml");
  await expect(dialog).toHaveCount(0);

  await page.getByRole("button", { name: "Save as a file" }).click();
  dialog = page.getByRole("dialog", { name: "Save custom-ollama as a file" });
  await dialog.getByRole("checkbox", { name: /Include the key/ }).check();
  download = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Save file" }).click();
  const file = await (await download).path();
  expect(readFileSync(file, "utf8")).toContain("key: sk-fixture-saved");
  expect(api.saved).toEqual([{ name: "custom-ollama", withKey: false }, { name: "custom-ollama", withKey: true }]);

  // A provider from Pointer's list is not a file.
  await page.goto("/providers/opencode-go");
  await expect(page.getByRole("button", { name: "Refresh models" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save as a file" })).toHaveCount(0);
});
