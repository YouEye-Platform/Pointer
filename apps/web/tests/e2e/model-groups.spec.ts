import { expect, test, type Page, type Route } from "@playwright/test";

const generatedAt = "2026-07-29T00:00:00.000Z";
const ranking = { sort: "recommended" as const, method: "mean_percentile" as const, sourceIds: [] };

function provider(providerId: string, available: boolean, suffix = "model") {
  return {
    providerModelKey: `${providerId}-${suffix}-key`,
    providerId,
    providerName: providerId === "provider-a" ? "Provider A" : providerId === "provider-b" ? "Provider B" : "Provider C",
    providerIconKey: null,
    rawModelId: `${providerId}/${suffix}`,
    pricing: { input: 1, output: 2, currency: "USD", source: "fixture", fetchedAt: generatedAt },
    capabilities: { tools: true, vision: false, streaming: true },
    contextWindow: 128_000,
    maxOutput: 8_192,
    available,
    accounts: available ? [{ id: `${providerId}-account`, nickname: "Personal" }] : [],
  };
}

function model(id: string, name: string, providers: ReturnType<typeof provider>[], rank: number) {
  const availableProviderIds = new Set(providers.filter((route) => route.available).map((route) => route.providerId));
  return {
    id,
    slug: id,
    name,
    creator: "Example Labs",
    creatorIconKey: null,
    modelIconKey: null,
    description: `${name} model`,
    contextWindow: 128_000,
    maxOutput: 8_192,
    capabilities: { reasoning: true, vision: false, tools: true, streaming: true },
    referencePricing: { input: 1, output: 2, currency: "USD", source: "fixture", fetchedAt: generatedAt },
    providerCount: new Set(providers.map((route) => route.providerId)).size,
    availableProviderCount: availableProviderIds.size,
    available: availableProviderIds.size > 0,
    providers,
    aliases: [],
    benchmarks: [],
    metadataSource: "fixture",
    metadataFetchedAt: generatedAt,
    recommendedRanking: {
      method: "mean_percentile" as const,
      rank,
      percentile: 1 - ((rank - 1) / 2),
      coverage: 1,
      eligibleSources: 1,
      sources: [],
    },
  };
}

const alpha = model("model/alpha", "Alpha Human Name", [provider("provider-a", true, "alpha")], 1);
const beta = model("model/beta", "Beta Human Name", [
  provider("provider-a", true, "beta"),
  provider("provider-b", true, "beta"),
], 2);
const gamma = model("model/gamma", "Gamma Human Name", [provider("provider-c", false, "gamma")], 3);
const speaker = { ...model("model/speaker", "Speaker Human Name", [provider("provider-a", true, "speaker")], 4), kind: "tts" };
const finder = { ...model("model/finder", "Finder Human Name", [provider("provider-a", true, "finder")], 5), kind: "embedding" };
/** The picker of one job asks for its kind; the Models page asks for none and gets the chat models of these tests. */
type Listed = typeof alpha & { kind?: string; alsoKinds?: string[] };
const allModels: Listed[] = [{ ...alpha, alsoKinds: ["decision"] }, beta, gamma];
const jobModels: Listed[] = [speaker, finder];

type Entry = {
  id: string;
  groupId: string;
  catalogEntityId: string;
  providerModelKey: string;
  modelId: string;
  modelName: string;
  modelSlug: string;
  modelIconKey: null;
  creator: string;
  providerId: string;
  providerAccountId: string | null;
  providerAccountNickname: string | null;
  providerName: string;
  providerIconKey: null;
  rawModelId: string;
  alias: string | null;
  enabled: boolean;
  position: number;
  hiddenAliases: string[];
  providerAvailable: boolean;
  needsReview: boolean;
  inputPrice: string;
  outputPrice: string;
  contextWindow: number;
  maxOutput: number;
  kind?: string; kinds?: string[]; modelKinds?: string[];
  voice?: string | null; voices?: string[];
  searchApps?: { instanceId: string; name: string; lastUsedAt: string }[];
};

type Group = {
  id: string;
  name: string;
  isDefault: boolean;
  position: number;
  createdAt: string;
  entries: Entry[];
  usedBy?: { instanceId: string; name: string }[];
};

function fixtureEntry(groupId: string, catalogModel = alpha, providerModelKey = alpha.providers[0].providerModelKey, providerAccountId?: string): Entry {
  const route = catalogModel.providers.find((candidate) => candidate.providerModelKey === providerModelKey)!;
  const account = route.accounts.find((candidate) => candidate.id === providerAccountId) ?? route.accounts[0];
  return {
    id: `entry-${groupId}-${catalogModel.id.replaceAll("/", "-")}`,
    groupId,
    catalogEntityId: catalogModel.id,
    providerModelKey,
    modelId: catalogModel.id,
    modelName: catalogModel.name,
    modelSlug: catalogModel.slug,
    modelIconKey: null,
    creator: catalogModel.creator,
    providerId: route.providerId,
    providerAccountId: account.id,
    providerAccountNickname: account.nickname,
    providerName: route.providerName,
    providerIconKey: null,
    rawModelId: route.rawModelId,
    alias: null,
    enabled: true,
    position: 0,
    hiddenAliases: ["big", "opus", "default"],
    providerAvailable: route.available,
    needsReview: false,
    inputPrice: "1",
    outputPrice: "2",
    contextWindow: 128_000,
    maxOutput: 8_192,
  };
}

function applyRoles(group: Group) {
  const roles = [
    ["big", "opus", "default"],
    ["medium", "sonnet", "secondary"],
    ["small", "haiku", "utility"],
  ];
  let enabledPosition = 0;
  group.entries.forEach((entry, position) => {
    entry.position = position;
    entry.hiddenAliases = entry.enabled ? roles[enabledPosition++] ?? [] : [];
  });
}

async function mockGroupsApi(page: Page) {
  const groups: Group[] = [
    {
      id: "group/default",
      name: "Default Picks",
      isDefault: true,
      position: 0,
      createdAt: generatedAt,
      entries: [fixtureEntry("group/default")],
    },
    {
      id: "group/secondary",
      name: "Secondary Picks",
      isDefault: false,
      position: 1,
      createdAt: generatedAt,
      entries: [],
    },
  ];
  const catalogRequests: URL[] = [];
  const mutations: Array<{ method: string; path: string; body: unknown }> = [];

  await page.addInitScript(() => localStorage.setItem("pointer_token", "fixture-jwt"));
  await page.route("**/api/**", async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === "/api/auth/me") {
      return route.fulfill({ json: { id: "user", email: "user@example.test", name: "User", role: "user" } });
    }
    if (url.pathname === "/api/catalog") {
      catalogRequests.push(url);
      const availability = url.searchParams.get("availability") ?? "all";
      const search = (url.searchParams.get("search") ?? "").toLowerCase();
      const pageNumber = Number(url.searchParams.get("page") ?? "1");
      const pageSize = Number(url.searchParams.get("pageSize") ?? "50");
      const kind = url.searchParams.get("kind");
      const filtered = [...allModels, ...(kind ? jobModels : [])].filter((item) => (!kind || (item.kind ?? "chat") === kind || item.alsoKinds?.includes(kind))
        && (availability !== "available" || item.available)
        && (!search || item.name.toLowerCase().includes(search)));
      const items = filtered.slice((pageNumber - 1) * pageSize, pageNumber * pageSize);
      return route.fulfill({
        json: {
          contractVersion: "1",
          snapshotId: "fixture",
          generatedAt,
          items,
          benchmarkDescriptors: [],
          ranking,
          sources: [],
          page: pageNumber,
          pageSize,
          total: filtered.length,
          facets: {
            creators: ["Example Labs"],
            providers: [
              { id: "provider-a", name: "Provider A", available: true },
              { id: "provider-b", name: "Provider B", available: true },
              { id: "provider-c", name: "Provider C", available: false },
            ],
          },
        },
      });
    }
    if (url.pathname === "/api/catalog/detail") {
      const item = allModels.find((candidate) => candidate.id === url.searchParams.get("slug"));
      return item
        ? route.fulfill({ json: { contractVersion: "1", snapshotId: "fixture", generatedAt, benchmarkDescriptors: [], ranking, sources: [], ...item } })
        : route.fulfill({ status: 404, json: { error: "Model not found" } });
    }
    if (url.pathname === "/api/groups" && request.method() === "GET") {
      return route.fulfill({ json: groups.map((group) => ({
        ...group,
        entries: undefined,
        previewEntries: group.entries.slice(0, 3),
        entryCount: group.entries.length,
        enabledEntryCount: group.entries.filter((entry) => entry.enabled).length,
      })) });
    }
    if (url.pathname === "/api/groups" && request.method() === "POST") {
      const body = request.postDataJSON() as { name: string };
      const group: Group = {
        id: `group/${groups.length + 1}`,
        name: body.name,
        isDefault: false,
        position: groups.length,
        createdAt: generatedAt,
        entries: [],
      };
      groups.push(group);
      mutations.push({ method: "POST", path: url.pathname, body });
      return route.fulfill({ status: 201, json: group });
    }
    if (url.pathname === "/api/groups/default") {
      return route.fulfill({ json: groups.find((group) => group.isDefault) });
    }

    const setDefault = url.pathname.match(/^\/api\/groups\/(.+)\/set-default$/);
    if (setDefault && request.method() === "PUT") {
      const id = decodeURIComponent(setDefault[1]);
      groups.forEach((group) => { group.isDefault = group.id === id; });
      mutations.push({ method: "PUT", path: url.pathname, body: {} });
      return route.fulfill({ json: groups.find((group) => group.id === id) });
    }
    const reorder = url.pathname.match(/^\/api\/groups\/(.+)\/entries\/reorder$/);
    if (reorder && request.method() === "PUT") {
      const id = decodeURIComponent(reorder[1]);
      const group = groups.find((candidate) => candidate.id === id)!;
      const body = request.postDataJSON() as { entryIds: string[]; kind: string };
      const moved = body.entryIds.map((entryId) => group.entries.find((entry) => entry.id === entryId)!);
      group.entries = group.entries.map((entry) => (entry.kinds ?? ["chat"]).includes(body.kind) ? moved.shift()! : entry);
      applyRoles(group);
      mutations.push({ method: "PUT", path: url.pathname, body });
      return route.fulfill({ json: { updated: true, entryIds: body.entryIds } });
    }
    const entries = url.pathname.match(/^\/api\/groups\/(.+)\/entries$/);
    if (entries && request.method() === "POST") {
      const id = decodeURIComponent(entries[1]);
      const group = groups.find((candidate) => candidate.id === id)!;
      const body = request.postDataJSON() as { catalogEntityId: string; providerModelKey: string; providerAccountId?: string; kind?: string };
      const catalogModel = [...allModels, ...jobModels].find((candidate) => candidate.id === body.catalogEntityId)!;
      const present = group.entries.find((candidate) => candidate.providerModelKey === body.providerModelKey);
      const entry = present ?? fixtureEntry(id, catalogModel, body.providerModelKey, body.providerAccountId);
      if (body.kind) entry.kinds = [...(present ? entry.kinds ?? ["chat"] : []), body.kind];
      if (!present) group.entries.push(entry);
      applyRoles(group);
      mutations.push({ method: "POST", path: url.pathname, body });
      return route.fulfill({ status: 201, json: entry });
    }
    const entryPath = url.pathname.match(/^\/api\/groups\/(.+)\/entries\/([^/]+)$/);
    if (entryPath) {
      const id = decodeURIComponent(entryPath[1]);
      const entryId = decodeURIComponent(entryPath[2]);
      const group = groups.find((candidate) => candidate.id === id)!;
      const entry = group.entries.find((candidate) => candidate.id === entryId)!;
      if (request.method() === "DELETE") {
        const left = (entry.kinds ?? []).filter((kind) => kind !== url.searchParams.get("kind"));
        if (left.length) entry.kinds = left; else group.entries = group.entries.filter((candidate) => candidate.id !== entryId);
        applyRoles(group);
        mutations.push({ method: "DELETE", path: url.pathname + url.search, body: null });
        return route.fulfill({ json: { deleted: true } });
      }
      const body = request.postDataJSON() as { providerModelKey?: string; providerAccountId?: string; alias?: string | null; enabled?: boolean; voice?: string | null };
      if ("voice" in body) entry.voice = body.voice;
      if (body.providerModelKey) {
        const catalogModel = allModels.find((candidate) => candidate.id === entry.catalogEntityId)!;
        const providerRoute = catalogModel.providers.find((candidate) => candidate.providerModelKey === body.providerModelKey)!;
        entry.providerModelKey = body.providerModelKey;
        entry.providerId = providerRoute.providerId;
        entry.providerName = providerRoute.providerName;
        entry.rawModelId = providerRoute.rawModelId;
        entry.providerAccountId = body.providerAccountId ?? providerRoute.accounts[0].id;
      }
      if ("alias" in body) entry.alias = body.alias ?? null;
      if ("enabled" in body) entry.enabled = body.enabled!;
      applyRoles(group);
      mutations.push({ method: "PUT", path: url.pathname, body });
      return route.fulfill({ json: entry });
    }
    const groupPath = url.pathname.match(/^\/api\/groups\/(.+)$/);
    if (groupPath) {
      const id = decodeURIComponent(groupPath[1]);
      const group = groups.find((candidate) => candidate.id === id);
      if (!group) return route.fulfill({ status: 404, json: { error: "Group not found" } });
      if (request.method() === "GET") return route.fulfill({ json: group });
      if (request.method() === "PUT") {
        const body = request.postDataJSON() as { name?: string };
        if (body.name) group.name = body.name;
        mutations.push({ method: "PUT", path: url.pathname, body });
        return route.fulfill({ json: group });
      }
      groups.splice(groups.indexOf(group), 1);
      mutations.push({ method: "DELETE", path: url.pathname, body: null });
      return route.fulfill({ json: { deleted: true } });
    }
    return route.fulfill({ status: 404, json: { error: `Unhandled fixture route: ${request.method()} ${url.pathname}` } });
  });

  return { groups, catalogRequests, mutations };
}

/** A provider choice in the group popover names the provider's model route and the account it uses. */
function routeValue(providerModelKey: string, providerAccountId: string) {
  return `${providerModelKey}\u0000${providerAccountId}`;
}

function latestCatalogRequest(requests: URL[]) {
  return requests[requests.length - 1];
}

test("Models defaults to added-provider availability and stars follow only the default group", async ({ page }) => {
  const fixture = await mockGroupsApi(page);
  await page.goto("/models");

  await expect(page.getByRole("heading", { name: "Models" })).toBeVisible();
  await expect(page.getByText("2 models from your providers", { exact: true })).toBeVisible();
  expect(latestCatalogRequest(fixture.catalogRequests).searchParams.get("availability")).toBe("available");
  expect(latestCatalogRequest(fixture.catalogRequests).searchParams.get("sort")).toBe("recommended");
  await expect(page.getByLabel("Instance")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Alpha Human Name" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Gamma Human Name" })).toHaveCount(0);

  const alphaStar = page.getByRole("button", { name: /Manage Alpha Human Name in Default Picks/ });
  const betaStar = page.getByRole("button", { name: /Add Beta Human Name to a model group/ });
  await expect(alphaStar).toHaveAttribute("aria-pressed", "true");
  await expect(betaStar).toHaveAttribute("aria-pressed", "false");

  await page.getByLabel("Show all models").check();
  await expect(page.getByRole("link", { name: "Gamma Human Name" })).toBeVisible();
  expect(latestCatalogRequest(fixture.catalogRequests).searchParams.get("availability")).toBe("all");
  await expect(page.getByRole("button", { name: /Add Gamma Human Name/ })).toBeDisabled();

  await page.getByRole("button", { name: "Grid" }).click();
  await expect(page.getByRole("button", { name: /Manage Alpha Human Name in Default Picks/ })).toHaveAttribute("aria-pressed", "true");
});

test("star popover always confirms exact group and provider routes", async ({ page }) => {
  const fixture = await mockGroupsApi(page);
  await page.goto("/models");

  const betaStar = page.getByRole("button", { name: /Add Beta Human Name/ });
  await betaStar.click();
  const popover = page.getByRole("dialog", { name: "Place Beta Human Name in a group" });
  await expect(popover).toBeVisible();
  await expect(popover.getByLabel("Group", { exact: true })).toHaveValue("group/default");
  await expect(popover.getByLabel("Provider")).toHaveValue("");
  await expect(popover.getByRole("option", { name: "Provider A" })).toHaveCount(1);
  await expect(popover.getByRole("option", { name: "Provider B" })).toHaveCount(1);

  await popover.getByLabel("Provider").selectOption({ label: "Provider B, Personal" });
  await popover.getByRole("button", { name: "OK", exact: true }).click();
  const managedBetaStar = page.getByRole("button", { name: /Manage Beta Human Name in Default Picks/ });
  await expect(managedBetaStar).toHaveAttribute("aria-pressed", "true");
  await expect(managedBetaStar).toBeFocused();
  expect(fixture.mutations.find((mutation) => mutation.method === "POST" && mutation.path.includes("/entries"))?.body).toEqual({
    catalogEntityId: "model/beta",
    providerModelKey: "provider-b-beta-key",
    providerAccountId: "provider-b-account",
  });

  await managedBetaStar.click();
  await expect(popover.getByLabel("Provider")).toHaveValue(routeValue("provider-b-beta-key", "provider-b-account"));
  await popover.getByLabel("Provider").selectOption({ label: "Provider A, Personal" });
  await popover.getByRole("button", { name: "OK", exact: true }).click();
  await expect.poll(() => fixture.mutations.some((mutation) => mutation.method === "PUT"
    && JSON.stringify(mutation.body) === JSON.stringify({ providerModelKey: "provider-a-beta-key", providerAccountId: "provider-a-account" }))).toBe(true);

  const alphaStar = page.getByRole("button", { name: /Manage Alpha Human Name/ });
  await alphaStar.click();
  const alphaPopover = page.getByRole("dialog", { name: "Place Alpha Human Name in a group" });
  await alphaPopover.getByLabel("Group", { exact: true }).selectOption("group/secondary");
  await expect(alphaPopover.getByLabel("Provider")).toHaveValue(routeValue("provider-a-alpha-key", "provider-a-account"));
  await alphaPopover.getByRole("button", { name: "OK", exact: true }).click();
  await expect(alphaPopover).toBeHidden();
  await expect(alphaStar).toHaveAttribute("aria-pressed", "true");
  expect(fixture.groups.find((group) => group.id === "group/secondary")?.entries).toHaveLength(1);
});

test("dedicated group page lists recommended models, searches, adds exact routes, and changes default", async ({ page }) => {
  const fixture = await mockGroupsApi(page);
  await page.goto("/groups");
  await expect(page.getByRole("heading", { name: "Model Groups" })).toBeVisible();
  await page.getByRole("link", { name: "Open Secondary Picks" }).click();
  await expect(page).toHaveURL(/\/groups\/group%2Fsecondary$/);
  await expect(page.getByRole("heading", { name: "Secondary Picks" })).toBeVisible();

  await page.getByRole("button", { name: "Add a model for Chat" }).click();
  const picker = page.getByRole("dialog", { name: "Add a model for Chat" });
  const choices = picker.getByRole("button", { name: /Human Name/ });
  await expect(choices).toHaveCount(2);
  await expect(choices.nth(0)).toContainText("Alpha Human Name");
  await expect(choices.nth(1)).toContainText("Beta Human Name");
  await expect(choices.nth(0)).not.toContainText("provider-a/alpha");

  await picker.getByLabel("Search available models").fill("Beta");
  await expect(choices).toHaveCount(1);
  const searchRequest = latestCatalogRequest(fixture.catalogRequests);
  expect(searchRequest.searchParams.get("search")).toBe("Beta");
  expect(searchRequest.searchParams.get("availability")).toBe("available");
  expect(searchRequest.searchParams.get("sort")).toBe("recommended");
  expect(searchRequest.searchParams.get("order")).toBe("asc");

  await choices.first().click();
  const providerStep = page.getByRole("dialog", { name: "Choose provider for Beta Human Name" });
  await providerStep.getByLabel("Provider route").selectOption("provider-b-beta-key");
  await expect(providerStep.getByLabel("Account")).toHaveValue("provider-b-account");
  await providerStep.getByRole("button", { name: "Add to group" }).click();
  const betaEntry = page.getByRole("listitem").filter({ hasText: "Beta Human Name" });
  await expect(betaEntry).toContainText("Provider B");
  await expect(betaEntry.getByText("big", { exact: true })).toBeVisible();
  expect(fixture.mutations.find((mutation) => mutation.method === "POST" && mutation.path.includes("/entries"))?.body).toMatchObject({
    catalogEntityId: "model/beta",
    providerModelKey: "provider-b-beta-key",
    providerAccountId: "provider-b-account",
  });

  await page.getByRole("button", { name: "Change provider" }).click();
  const changeProvider = page.getByRole("dialog", { name: "Provider for Beta Human Name" });
  await changeProvider.getByLabel("Provider").selectOption({ label: "Provider A, Personal, provider-a/beta" });
  await changeProvider.getByRole("button", { name: "Update provider" }).click();
  await expect(changeProvider).toBeHidden();
  await expect(betaEntry).toContainText("Provider A");

  await page.getByRole("button", { name: "Set as default" }).click();
  await expect(page.getByText("Default group", { exact: true })).toBeVisible();
  expect(fixture.groups.find((group) => group.id === "group/secondary")?.isDefault).toBe(true);
});

test("a group is one list per job, each with its own order, voice and warning", async ({ page }) => {
  const fixture = await mockGroupsApi(page);
  const group = fixture.groups[0]!;
  const add = (item: typeof speaker, extra: Partial<Entry>) => group.entries.push({ ...fixtureEntry(group.id, item, item.providers[0]!.providerModelKey), hiddenAliases: [], ...extra });
  add(beta as typeof speaker, { kinds: ["chat"], modelKinds: ["chat"] });
  add(speaker, { kinds: ["tts"], modelKinds: ["tts"], voice: null, voices: ["amber", "coral"] });
  add(finder, { kinds: ["embedding"], modelKinds: ["embedding"], searchApps: [{ instanceId: "ins/notes", name: "Notes", lastUsedAt: generatedAt }] });
  group.usedBy = [{ instanceId: "ins/notes", name: "Notes" }, { instanceId: "ins/photos", name: "Photos" }];
  await page.goto("/groups/group%2Fdefault");

  const list = (name: string) => page.getByRole("region", { name, exact: true });
  await expect(page.getByRole("main").getByRole("heading", { level: 2 })).toHaveText(["Chat", "Text to speech", "Embeddings", "Routing choices"]);
  await expect(page.getByRole("link", { name: "Notes" })).toHaveAttribute("href", "/instances/ins%2Fnotes");
  await expect(list("Chat").getByRole("listitem").filter({ hasText: "First choice" })).toContainText("Alpha Human Name");
  await expect(list("Embeddings")).toContainText("Search in Notes is built on it");

  // Moving a chat model names the list it moves in.
  await list("Chat").getByRole("button", { name: "Move Beta Human Name up" }).click();
  await expect(list("Chat").getByRole("listitem").first()).toContainText("Beta Human Name");
  const [alphaId, betaId] = ["entry-group/default-model-alpha", "entry-group/default-model-beta"];
  expect(fixture.mutations.at(-1)?.body).toEqual({ entryIds: [betaId, alphaId], kind: "chat" });

  await list("Text to speech").getByLabel("Voice").selectOption("coral");
  await expect.poll(() => fixture.mutations.at(-1)?.body).toEqual({ voice: "coral" });

  // A model that also makes decisions joins that list as the row it already is.
  await page.getByRole("button", { name: "Add another job" }).click();
  await page.getByRole("dialog", { name: "Add another job" }).getByRole("button", { name: /^Decisions/ }).click();
  const picker = page.getByRole("dialog", { name: "Add a model for Decisions" });
  await expect(picker.getByRole("button", { name: /Human Name/ })).toHaveCount(1);
  await picker.getByRole("button", { name: /Alpha Human Name/ }).click();
  await page.getByRole("dialog", { name: /^Choose provider/ }).getByRole("button", { name: "Add to group" }).click();
  await expect(list("Decisions")).toContainText("Also in Chat");
  expect(fixture.mutations.at(-1)?.body).toMatchObject({ catalogEntityId: "model/alpha", kind: "decision" });

  // Its alias is one, shown in both lists: leaving the other field untouched never brings an old one back.
  const aliasIn = (name: string) => list(name).getByRole("listitem").filter({ hasText: "alpha" }).getByLabel("Alias");
  for (const alias of ["First alias", "Second alias"]) {
    await aliasIn("Chat").fill(alias);
    await aliasIn("Chat").press("Tab");
    await expect(aliasIn("Decisions")).toHaveValue(alias);
    await aliasIn("Decisions").focus();
    await aliasIn("Decisions").blur();
  }
  await expect(aliasIn("Chat")).toHaveValue("Second alias");
  expect(fixture.mutations.at(-1)?.body).toEqual({ alias: "Second alias" });
  await aliasIn("Chat").fill("");
  await aliasIn("Chat").press("Tab");
  await expect(aliasIn("Decisions")).toHaveValue("");

  // Out of one list, it stays in the other.
  await list("Decisions").getByRole("button", { name: "Remove Alpha Human Name" }).click();
  await expect(page.getByRole("dialog")).toContainText("stays in the group's other lists");
  await page.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
  await expect(list("Decisions")).toHaveCount(0);
  await expect(list("Chat")).toContainText("Alpha Human Name");

  // The search an app built goes with its model: say whose.
  await list("Embeddings").getByRole("button", { name: "Remove Finder Human Name" }).click();
  await expect(page.getByRole("dialog")).toContainText("Notes built a search on this model");
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await expect(list("Embeddings")).toContainText("Finder Human Name");
});

test("the model picker shows its list when the answer comes at once", async ({ page }) => {
  await mockGroupsApi(page);
  await page.goto("/groups/group%2Fsecondary");
  await page.getByRole("button", { name: "Add a model for Chat" }).click();
  const choices = page.getByRole("dialog").getByRole("button", { name: /Human Name/ });
  await expect(choices).toHaveCount(2);
  // Longer than a search waits for the next key: the list used to be cleared then.
  await page.waitForTimeout(500);
  await expect(choices).toHaveCount(2);
});

test("star popover and group controls remain keyboard and mobile accessible", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockGroupsApi(page);
  await page.goto("/models");

  const star = page.getByRole("button", { name: /Add Beta Human Name/ });
  const starBox = await star.boundingBox();
  expect(starBox?.width).toBeGreaterThanOrEqual(44);
  expect(starBox?.height).toBeGreaterThanOrEqual(44);
  await star.click();
  const popover = page.getByRole("dialog", { name: "Place Beta Human Name in a group" });
  const popoverBox = await popover.boundingBox();
  expect(popoverBox).not.toBeNull();
  expect(popoverBox!.x).toBeGreaterThanOrEqual(0);
  expect(popoverBox!.x + popoverBox!.width).toBeLessThanOrEqual(390);
  expect(popoverBox!.y).toBeGreaterThanOrEqual(0);
  expect(popoverBox!.y + popoverBox!.height).toBeLessThanOrEqual(844);

  await page.keyboard.press("Escape");
  await expect(popover).toBeHidden();
  await expect(star).toBeFocused();

  await page.goto("/groups/group%2Fsecondary");
  await expect(page.getByRole("heading", { name: "Secondary Picks" })).toBeVisible();
  const widths = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    page: document.documentElement.scrollWidth,
  }));
  expect(widths.page).toBeLessThanOrEqual(widths.viewport);
});
