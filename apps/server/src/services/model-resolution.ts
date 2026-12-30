import { groupComboSchema, groupComboId } from "./group-combos";
import { registry } from "../providers/registry";
import { persistedToolCapability, toolCapability, toolCapabilityValue, type ToolCapability } from "../gateway/tool-capability";
import { wireCapabilityOverridesSchema, type WireCapabilityOverrides } from "../gateway/wire-capabilities";
import { db, schema } from "../db";
import { eq, and, asc, inArray, isNotNull } from "drizzle-orm";
import { isModelAllowed, type ApiKeyContext } from "../middleware/api-key";
import { servedJobs } from "./group-jobs";
import { storedModelKinds, storedVoices, type ModelKind } from "./model-kind";
import {
  isReservedModelAlias,
  POSITIONAL_MODEL_ALIASES,
  RESERVED_MODEL_ALIASES,
  normalizeManualModelAlias,
  normalizeModelLookupKey,
} from "./model-aliases";

export type ModelEntry = {
  displayName: string;
  modelId: string;
  providerId: string;
  providerAccountId: string | null;
  providerModelId: string;
  engineSelector?: string | null;
  /** The first of `kinds`; only chat models serve the chat protocols and the group aliases. */
  kind: ModelKind;
  /** What the instance may use the model for: the lists of the group it is in, else everything it does. */
  kinds: ModelKind[];
  /** Everything the model does, its main kind first; more than `kinds` when the group uses it for less. */
  modelKinds: ModelKind[];
  /** The name a request sends. An embedding model goes by the provider's own id of it, which neither a refreshed
   *  catalogue nor an alias changes: vectors stored under one model cannot be read by another. */
  requestName: string;
  /** A text-to-speech model's voice in this group, and the voices its provider lists for it. */
  voice: string | null;
  voices: string[] | null;
  combo?: { id: string; strategy: "failover" | "round-robin"; targets: Array<{ route: ModelEntry; weight: number }> };
  /** False when no connection serves the route now (its connection was removed, turned off or no longer offers
   *  the model): it is not listed to apps, and a request names its connection as unavailable. */
  live?: boolean;
  catalogEntityId: string | null;
  nativeFormat: "chat-completions" | "messages" | "responses" | "google-generate-content" | null;
  nativeEndpoint: string | null;
  contextWindow: number | null;
  maxOutput: number | null;
  inputPrice: number | null;
  outputPrice: number | null;
  providerMethods: string[];
  wireCapabilities?: WireCapabilityOverrides;
  capabilityEvidence?: { tools: ToolCapability };
  capabilities: {
    streaming: boolean;
    tools: boolean | null;
    vision: boolean;
    reasoning: boolean;
  };
};

type CatalogRow = {
  name: string;
  contextWindow: number | null;
  maxOutput: number | null;
  isReasoning: boolean;
  supportsVision: boolean;
  supportsTools: boolean;
  supportsStreaming: boolean;
};

export type ProviderModelLookupRow = {
  id?: string;
  providerId: string;
  modelId: string;
  providerModelId: string;
  canonicalModelId: string | null;
  catalogEntityId: string | null;
  inputPrice: string | null;
  outputPrice: string | null;
  contextWindow: number | null;
  maxOutput: number | null;
  supportsStreaming: boolean | null;
  supportsTools: boolean | null;
  supportsVision: boolean | null;
  nativeFormat?: string | null;
  nativeEndpoint?: string | null;
  rawMetadata?: unknown;
};

function providerMethods(value: unknown): string[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  const methods = (value as { supportedGenerationMethods?: unknown }).supportedGenerationMethods;
  return Array.isArray(methods)
    ? methods.filter((method): method is string => typeof method === "string")
    : [];
}

export function buildProviderModelLookup(rows: ProviderModelLookupRow[]) {
  const byModelId = new Map<string, ProviderModelLookupRow>();
  const byProviderModelId = new Map<string, ProviderModelLookupRow>();
  const byCanonicalId = new Map<string, ProviderModelLookupRow>();
  const byCatalogEntityId = new Map<string, ProviderModelLookupRow>();
  const byRecordId = new Map<string, ProviderModelLookupRow>();
  const byBaseName = new Map<string, ProviderModelLookupRow>();

  for (const row of rows) {
    const modelId = row.modelId.toLowerCase();
    const providerModelId = row.providerModelId.toLowerCase();
    if (row.id) byRecordId.set(`${row.providerId}:${row.id.toLowerCase()}`, row);
    byModelId.set(`${row.providerId}:${modelId}`, row);
    byProviderModelId.set(`${row.providerId}:${providerModelId}`, row);
    if (row.canonicalModelId) {
      byCanonicalId.set(`${row.providerId}:${row.canonicalModelId.toLowerCase()}`, row);
    }
    if (row.catalogEntityId) {
      byCatalogEntityId.set(`${row.providerId}:${row.catalogEntityId.toLowerCase()}`, row);
    }
    const slash = modelId.indexOf("/");
    if (slash > 0) byBaseName.set(`${row.providerId}:${modelId.slice(slash + 1)}`, row);
  }

  return (providerId: string, requestedModelId: string): ProviderModelLookupRow | null => {
    const modelId = requestedModelId.toLowerCase();
    let row = byModelId.get(`${providerId}:${modelId}`);
    if (row) return row;
    const slash = modelId.indexOf("/");
    if (slash > 0) {
      const base = modelId.slice(slash + 1);
      row = byModelId.get(`${providerId}:${base}`) ?? byBaseName.get(`${providerId}:${base}`);
      if (row) return row;
    }
    return byProviderModelId.get(`${providerId}:${modelId}`)
      ?? byCanonicalId.get(`${providerId}:${modelId}`)
      ?? byCatalogEntityId.get(`${providerId}:${modelId}`)
      ?? byRecordId.get(`${providerId}:${modelId}`)
      ?? null;
  };
}

// ── Lookup Caches ─────────────────────────────────────────────

export type InstanceModelIndex = {
  advertisedModels: ModelEntry[];
  routesByName: Map<string, ModelEntry>;
};

const instanceLookupCache = new Map<string, { index: InstanceModelIndex; builtAt: number }>();

export function invalidateModelResolutionCache(instanceId?: string) {
  if (instanceId) instanceLookupCache.delete(instanceId);
  else instanceLookupCache.clear();
}
const LOOKUP_TTL_MS = 60_000; // 1 minute

function normalizeNativeFormat(
  value: string | null | undefined
): ModelEntry["nativeFormat"] {
  return value === "chat-completions"
    || value === "messages"
    || value === "responses"
    || value === "google-generate-content"
    ? value
    : null;
}

let catalogCache: { data: Map<string, CatalogRow>; builtAt: number } | null = null;
const CATALOG_TTL_MS = 5 * 60_000; // 5 minutes

// ── Display Name Helpers ──────────────────────────────────────

const COMMON_PREFIXES = [
  "anthropic", "openai", "google", "meta-llama", "mistralai",
  "deepseek", "qwen", "x-ai", "z-ai", "moonshotai",
];

function stripCreatorPrefix(name: string): string {
  const colonIdx = name.indexOf(": ");
  if (colonIdx > 0 && colonIdx < 30) return name.slice(colonIdx + 2);
  return name;
}

function titleCase(id: string): string {
  return id
    .split(/[-_]/)
    .map((w) => (/^\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

function resolveDisplayName(modelId: string, catalog: Map<string, CatalogRow>): string {
  // 1. Exact match in catalog
  const entry = catalog.get(modelId);
  if (entry && entry.name !== modelId) return stripCreatorPrefix(entry.name);

  // 2. Try with common provider prefixes for unprefixed IDs
  for (const prefix of COMMON_PREFIXES) {
    const prefixed = `${prefix}/${modelId}`;
    const prefixedEntry = catalog.get(prefixed);
    if (prefixedEntry && prefixedEntry.name !== prefixed) return stripCreatorPrefix(prefixedEntry.name);
  }

  // 3. Fallback: title-case the model ID (strip leading provider prefix first)
  const slashIdx = modelId.indexOf("/");
  const base = slashIdx > 0 ? modelId.slice(slashIdx + 1) : modelId;
  return titleCase(base);
}

export type ModelIndexInput = {
  displayName: string;
  modelId: string;
  providerId: string;
  providerAccountId?: string | null;
  entry: ModelEntry;
  /** Set for an instance's direct models (its account's or provider's name). Their names are checked when this
   *  release writes them, but an older release on the same database, or a group entry added later, can still give
   *  one a name that is taken: it is then offered as "<name> (<label>)", or left out with a log line, and the
   *  instance's other models keep routing. A group entry's clash still fails closed (groups check their names). */
  clashLabel?: string | null;
};

function modelRouteIdentity(modelId: string, providerId: string, providerAccountId?: string | null): string {
  return `${providerId}\u0000${providerAccountId ?? ""}\u0000${modelId}`;
}

type NamedRoute = { modelId: string; providerId: string; providerAccountId?: string | null; alias: string | null };

/** The name a direct instance model is offered under before it is made unique: its alias, else the catalogue's
 *  name for a typed-in model; `provider/model` for a model switched on from a provider's list. */
function directModelDisplayName(row: NamedRoute & { source: string | null }, catalog: Map<string, CatalogRow>) {
  return row.source === "provider" ? `${row.providerId}/${row.modelId}` : row.alias || resolveDisplayName(row.modelId, catalog);
}

/** Group entries first, then typed-in direct models, then provider-switched ones; a route offered once already
 *  (the same model, provider and account) is not offered again. Resolution and the instance routes' name check
 *  both read the instance through this. */
function instancePublicRoutes<G extends NamedRoute, M extends NamedRoute & { source: string | null }>(
  groupEntries: G[],
  instanceModels: M[],
  catalog: Map<string, CatalogRow>,
) {
  const seen = new Set<string>();
  const routes: Array<{ displayName: string } & ({ kind: "group"; row: G } | { kind: "direct"; row: M })> = [];
  const offer = (row: NamedRoute) => {
    const key = modelRouteIdentity(row.modelId, row.providerId, row.providerAccountId);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  for (const row of groupEntries) if (offer(row)) routes.push({ kind: "group", row, displayName: row.alias || resolveDisplayName(row.modelId, catalog) });
  for (const source of ["custom", "provider"] as const) {
    for (const row of instanceModels) {
      if ((row.source === "provider") !== (source === "provider") || !offer(row)) continue;
      routes.push({ kind: "direct", row, displayName: directModelDisplayName(row, catalog) });
    }
  }
  return routes;
}

/** The name a group's entry is offered under, as `buildModelIndex` gives it. */
export async function publicModelNames(): Promise<(alias: string | null, modelId: string) => string> {
  const catalog = await getCatalogCache();
  return (alias, modelId) => normalizeManualModelAlias(alias || resolveDisplayName(modelId, catalog)) || modelId;
}

function publicNameKey(displayName: string, modelId: string) {
  return normalizeModelLookupKey(normalizeManualModelAlias(displayName) || modelId);
}

const loggedNameClashes = new Set<string>();

type NameInput = Omit<ModelIndexInput, "entry">;

/** The name a route is offered under given the names before it, or why it has none: a group entry's clash fails
 *  closed; a direct model's is labelled or left out (see `clashLabel`). */
function offeredName(input: NameInput, usedNames: Set<string>): { name: string } | { leftOut: string } {
  const base = normalizeManualModelAlias(input.displayName) || input.modelId;
  const baseKey = normalizeModelLookupKey(base);
  const free = (key: string) => !usedNames.has(key) && !RESERVED_MODEL_ALIASES.has(key);
  if (free(baseKey)) return { name: base };
  if (input.clashLabel === undefined) {
    if (RESERVED_MODEL_ALIASES.has(baseKey)) throw new Error(`Public model name is reserved for positional routing: ${base}`);
    throw new Error(`Duplicate public model name: ${base}`);
  }
  const labelled = input.clashLabel ? normalizeManualModelAlias(`${base} (${input.clashLabel})`) : null;
  if (labelled && free(normalizeModelLookupKey(labelled))) return { name: labelled };
  return { leftOut: base };
}

function uniqueAdvertisedName(input: ModelIndexInput, usedNames: Set<string>): string | null {
  const offered = offeredName(input, usedNames);
  if ("name" in offered) return offered.name;
  const clash = `${input.providerId}/${input.providerAccountId ?? ""}/${input.modelId}: ${offered.leftOut}`;
  if (!loggedNameClashes.has(clash)) {
    loggedNameClashes.add(clash);
    console.warn(`[model-resolution] left out a direct instance model whose public name is taken: ${clash}`);
  }
  return null;
}

export function buildModelIndex(
  advertisedInputs: ModelIndexInput[],
  roleCandidates: Array<Pick<ModelIndexInput, "modelId" | "providerId" | "providerAccountId">>,
): InstanceModelIndex {
  const advertisedModels: ModelEntry[] = [];
  const routesByName = new Map<string, ModelEntry>();
  const advertisedByIdentity = new Map<string, ModelEntry>();
  const usedNames = new Set<string>();

  for (const input of advertisedInputs) {
    const displayName = uniqueAdvertisedName(input, usedNames);
    if (displayName === null) continue;
    const key = normalizeModelLookupKey(displayName);
    const entry = { ...input.entry, displayName, requestName: input.entry.kind === "embedding" ? input.entry.providerModelId : displayName };
    usedNames.add(key);
    routesByName.set(key, entry);
    advertisedModels.push(entry);
    advertisedByIdentity.set(modelRouteIdentity(input.modelId, input.providerId, input.providerAccountId), entry);
  }

  // The positional aliases (default, utility, …) are chat roles: image, speech
  // and video entries keep their names but never take a role slot.
  const roleEntries = roleCandidates.map(candidate =>
    advertisedByIdentity.get(modelRouteIdentity(candidate.modelId, candidate.providerId, candidate.providerAccountId)))
    // An unadvertised slot stays empty as before; only media entries give up their slot.
    .filter(entry => entry === undefined || entry.kinds.includes("chat"));
  for (const [slot, aliases] of POSITIONAL_MODEL_ALIASES.entries()) {
    // A group with fewer chat models than slots: an empty slot (secondary, utility) answers with the default model, so
    // an app asking for `utility` in a one-model group is served instead of refused.
    const entry = slot < roleEntries.length ? roleEntries[slot] : roleEntries[0];
    if (!entry) continue;
    for (const alias of aliases) routesByName.set(alias, entry);
  }

  return { advertisedModels, routesByName };
}

async function getCatalogCache(): Promise<Map<string, CatalogRow>> {
  if (catalogCache && Date.now() - catalogCache.builtAt < CATALOG_TTL_MS) {
    return catalogCache.data;
  }

  const rows = await db
    .select({
      modelId: schema.modelCatalog.modelId,
      name: schema.modelCatalog.name,
      contextWindow: schema.modelCatalog.contextWindow,
      maxOutput: schema.modelCatalog.maxOutput,
      isReasoning: schema.modelCatalog.isReasoning,
      supportsVision: schema.modelCatalog.supportsVision,
      supportsTools: schema.modelCatalog.supportsTools,
      supportsStreaming: schema.modelCatalog.supportsStreaming,
    })
    .from(schema.modelCatalog);

  const map = new Map<string, CatalogRow>();
  for (const r of rows) {
    map.set(r.modelId, {
      name: r.name,
      contextWindow: r.contextWindow,
      maxOutput: r.maxOutput,
      isReasoning: r.isReasoning ?? false,
      supportsVision: r.supportsVision ?? false,
      supportsTools: r.supportsTools ?? false,
      supportsStreaming: r.supportsStreaming ?? true,
    });
  }

  catalogCache = { data: map, builtAt: Date.now() };
  return map;
}

/**
 * What tells two copies of one model apart in their names, for the given routes: the account's name as the accounts
 * list shows it (its nickname, else the provider's name and the end of its id), or the provider's name for a model
 * without an account. The instance routes name a second copy with it, and resolution names a clashing one the same way.
 */
export async function loadRouteLabels(routes: Array<{ providerId: string; providerAccountId?: string | null }>) {
  const providerIds = [...new Set(routes.map(route => route.providerId))];
  const accountIds = [...new Set(routes.map(route => route.providerAccountId).filter((id): id is string => Boolean(id)))];
  const [providers, accounts] = await Promise.all([
    providerIds.length
      ? db.select({ id: schema.providers.id, name: schema.providers.name }).from(schema.providers).where(inArray(schema.providers.id, providerIds))
      : [],
    accountIds.length
      ? db.select({ id: schema.providerAccounts.id, nickname: schema.providerAccounts.nickname }).from(schema.providerAccounts)
        .where(inArray(schema.providerAccounts.id, accountIds))
      : [],
  ]);
  const providerNames = new Map(providers.map(row => [row.id, row.name]));
  const nicknames = new Map(accounts.map(row => [row.id, row.nickname]));
  return (providerId: string, providerAccountId?: string | null) => {
    const providerName = providerNames.get(providerId) ?? providerId;
    if (!providerAccountId) return providerName;
    return nicknames.get(providerAccountId) || `${providerName} · ${providerAccountId.slice(-6)}`;
  };
}

// ── Instance Lookup Builder ───────────────────────────────────

export async function buildInstanceModelIndex(instanceId: string): Promise<InstanceModelIndex> {
  const catalog = await getCatalogCache();

  // 1. Get instance's model group
  const [inst] = await db
    .select({
      userId: schema.instances.userId,
      modelGroupId: schema.instances.modelGroupId,
      origin: schema.instances.origin,
      state: schema.instances.state,
    })
    .from(schema.instances)
    .where(eq(schema.instances.id, instanceId))
    .limit(1);

  // 2. Load group entries (ordered by position)
  let groupEntries: { id: string; modelId: string; providerId: string; providerAccountId: string | null; providerModelKey: string | null; alias: string | null; position: number | null; kinds: unknown; voice: string | null }[] = [];
  if (inst?.modelGroupId) {
    groupEntries = await db
      .select({
        id: schema.modelGroupEntries.id,
        modelId: schema.modelGroupEntries.modelId,
        providerId: schema.modelGroupEntries.providerId,
        providerAccountId: schema.modelGroupEntries.providerAccountId,
        providerModelKey: schema.modelGroupEntries.providerModelKey,
        alias: schema.modelGroupEntries.alias,
        position: schema.modelGroupEntries.position,
        kinds: schema.modelGroupEntries.kinds,
        voice: schema.modelGroupEntries.voice,
      })
      .from(schema.modelGroupEntries)
      .where(and(eq(schema.modelGroupEntries.groupId, inst.modelGroupId), eq(schema.modelGroupEntries.enabled, true)))
      .orderBy(
        asc(schema.modelGroupEntries.position),
        asc(schema.modelGroupEntries.createdAt),
        asc(schema.modelGroupEntries.id),
      );
  }

  // 3. Load all instance models (single query, filter in memory)
  // Managed application instances are group-authoritative. Direct instance
  // models remain a standalone feature and may narrow/extend only local
  // instances.
  const allInstanceModels = inst?.origin === "managed"
    ? []
    : await db
      .select({
        modelId: schema.instanceModels.modelId,
        providerId: schema.instanceModels.providerId,
        providerAccountId: schema.instanceModels.providerAccountId,
        alias: schema.instanceModels.alias,
        source: schema.instanceModels.source,
        priority: schema.instanceModels.priority,
      })
      .from(schema.instanceModels)
      .where(and(eq(schema.instanceModels.instanceId, instanceId), eq(schema.instanceModels.enabled, true)))
      // A stable order, so a clashing copy keeps the same label from one build of the index to the next.
      .orderBy(asc(schema.instanceModels.id));

  // Collect all provider IDs for batch query
  const allProviderIds = new Set<string>();
  for (const e of groupEntries) allProviderIds.add(e.providerId);
  for (const e of allInstanceModels) allProviderIds.add(e.providerId);

  // 4. Batch load provider_models for spec resolution + providerModelId lookup
  let allPMs: ProviderModelLookupRow[] = [];
  if (allProviderIds.size > 0) {
    allPMs = await db
      .select({
        id: schema.providerModels.id,
        providerId: schema.providerModels.providerId,
        modelId: schema.providerModels.modelId,
        providerModelId: schema.providerModels.providerModelId,
        canonicalModelId: schema.providerModels.canonicalModelId,
        catalogEntityId: schema.providerModels.catalogEntityId,
        inputPrice: schema.providerModels.inputPrice,
        outputPrice: schema.providerModels.outputPrice,
        contextWindow: schema.providerModels.contextWindow,
        maxOutput: schema.providerModels.maxOutput,
        supportsStreaming: schema.providerModels.supportsStreaming,
        supportsTools: schema.providerModels.supportsTools,
        supportsVision: schema.providerModels.supportsVision,
        nativeFormat: schema.providerModels.nativeFormat,
        nativeEndpoint: schema.providerModels.nativeEndpoint,
        rawMetadata: schema.providerModels.rawMetadata,
      })
      .from(schema.providerModels)
      .where(and(
        inArray(schema.providerModels.providerId, [...allProviderIds]),
        ...(inst?.origin === "managed" ? [isNotNull(schema.providerModels.catalogEntityId)] : [])
      ));
  }

  // Account discovery is endpoint-scoped: two compatible endpoints may report the
  // same model ID with different tool semantics. Never borrow their evidence.
  const accountIds = [...new Set([...groupEntries, ...allInstanceModels]
    .map(row => row.providerAccountId).filter((id): id is string => Boolean(id)))];
  const accountOverrides = new Map<string, { tools?: boolean; observedAt: string }>();
  const liveRoutes = new Set<string>();
  const accountEvidence = new Map<string, { rawMetadata: unknown; discoveredAt: Date | null }>();
  if (accountIds.length) {
    const accounts = await db.select({ id: schema.providerAccounts.id, overrides: schema.providerAccounts.capabilityOverrides, updatedAt: schema.providerAccounts.updatedAt,
      status: schema.providerAccounts.status, engineProvider: schema.providerAccounts.engineProvider })
      .from(schema.providerAccounts).where(inArray(schema.providerAccounts.id, accountIds));
    for (const account of accounts) accountOverrides.set(account.id, { ...account.overrides, observedAt: account.updatedAt.toISOString() });
    // The rule of `authorizedTargets` (routes/inference.ts): an active engine connection still offering the model.
    const live = accounts.filter(account => account.status === "active" && account.engineProvider).map(account => account.id);
    if (live.length) for (const row of await db.select({ accountId: schema.providerAccountModels.providerAccountId,
      providerId: schema.providerModels.providerId, providerModelId: schema.providerModels.providerModelId })
      .from(schema.providerAccountModels)
      .innerJoin(schema.providerModels, eq(schema.providerModels.id, schema.providerAccountModels.providerModelId))
      .where(inArray(schema.providerAccountModels.providerAccountId, live)))
      liveRoutes.add(modelRouteIdentity(row.providerModelId, row.providerId, row.accountId));
    const evidence = await db.select({ accountId: schema.providerAccountModels.providerAccountId,
      modelId: schema.providerAccountModels.providerModelId, rawMetadata: schema.providerAccountModels.rawMetadata,
      discoveredAt: schema.providerAccountModels.discoveredAt })
      .from(schema.providerAccountModels).where(inArray(schema.providerAccountModels.providerAccountId, accountIds));
    for (const row of evidence) accountEvidence.set(`${row.accountId}:${row.modelId}`, row);
  }

  const lookupPM = buildProviderModelLookup(allPMs);

  function buildEntry(displayName: string, modelId: string, providerId: string, providerModelKey?: string | null, providerAccountId?: string | null,
    inGroup?: { kinds: unknown; voice: string | null }): ModelEntry {
    const pm = lookupPM(providerId, providerModelKey ?? modelId) ?? lookupPM(providerId, modelId);
    let cat = catalog.get(modelId) || null;
    if (!cat) {
      for (const prefix of COMMON_PREFIXES) {
        cat = catalog.get(`${prefix}/${modelId}`) || null;
        if (cat) break;
      }
    }

    const accountModel = pm?.id && providerAccountId ? accountEvidence.get(`${providerAccountId}:${pm.id}`) : undefined;
    const raw = accountModel?.rawMetadata ?? pm?.rawMetadata;
    const manifest = registry.getProvider(providerId)?.manifest;
    const fallback = manifest?.models?.capabilityFallbacks?.find(row =>
      row.modelId.toLowerCase() === (pm?.providerModelId ?? modelId).toLowerCase())?.supportsTools;
    const observedAt = accountModel?.discoveredAt?.toISOString() ?? null;
    const override = providerAccountId ? accountOverrides.get(providerAccountId)?.tools : undefined;
    const tools = typeof override === "boolean" ? toolCapability(override, "endpoint.override", accountOverrides.get(providerAccountId!)?.observedAt ?? null)
      : persistedToolCapability(raw, accountModel?.rawMetadata != null ? null : pm?.supportsTools ?? cat?.supportsTools, fallback, observedAt);
    const modelKinds = storedModelKinds(raw);
    const kinds = inGroup ? servedJobs(inGroup, raw) : modelKinds;
    return {
      displayName,
      requestName: displayName,
      modelId,
      providerId,
      providerAccountId: providerAccountId ?? null,
      providerModelId: pm?.providerModelId || modelId,
      live: Boolean(providerAccountId && liveRoutes.has(modelRouteIdentity(pm?.providerModelId || modelId, providerId, providerAccountId))),
      engineSelector: typeof (raw as { engineSelector?: unknown } | null)?.engineSelector === "string"
        ? (raw as { engineSelector: string }).engineSelector : null,
      kind: kinds[0] ?? modelKinds[0]!,
      kinds,
      modelKinds,
      voice: inGroup?.voice ?? null,
      voices: storedVoices(raw) ?? null,
      catalogEntityId: pm?.catalogEntityId ?? null,
      nativeFormat: normalizeNativeFormat(pm?.nativeFormat),
      nativeEndpoint: pm?.nativeEndpoint ?? null,
      contextWindow: pm?.contextWindow ?? cat?.contextWindow ?? null,
      maxOutput: pm?.maxOutput ?? cat?.maxOutput ?? null,
      inputPrice: pm?.inputPrice != null ? Number(pm.inputPrice) : null,
      outputPrice: pm?.outputPrice != null ? Number(pm.outputPrice) : null,
      providerMethods: providerMethods(pm?.rawMetadata),
      wireCapabilities: (() => { const metadata = raw as { wireCapabilities?: unknown } | undefined; const parsed = wireCapabilityOverridesSchema.safeParse(metadata?.wireCapabilities); return parsed.success ? parsed.data : {}; })(),
      capabilityEvidence: { tools },
      capabilities: {
        streaming: pm?.supportsStreaming ?? cat?.supportsStreaming ?? true,
        tools: toolCapabilityValue(tools),
        vision: pm?.supportsVision ?? cat?.supportsVision ?? false,
        reasoning: typeof (pm?.rawMetadata as {supportsReasoning?: unknown})?.supportsReasoning === "boolean" ? (pm!.rawMetadata as {supportsReasoning: boolean}).supportsReasoning : cat?.isReasoning ?? false,
      },
    };
  }

  // 5. Build advertised entries independently from accepted routing aliases.
  const pending: ModelIndexInput[] = [];
  const labelOf = await loadRouteLabels(allInstanceModels);

  // Group entries (highest priority), then typed-in direct models, then provider-switched ones (`provider/model`).
  for (const route of instancePublicRoutes(groupEntries, allInstanceModels, catalog)) {
    const e = route.row;
    pending.push({
      displayName: route.displayName,
      modelId: e.modelId,
      providerId: e.providerId,
      providerAccountId: e.providerAccountId,
      entry: buildEntry(route.displayName, e.modelId, e.providerId, route.kind === "group" ? route.row.providerModelKey : null, e.providerAccountId,
        route.kind === "group" ? route.row : undefined),
      ...(route.kind === "direct" ? { clashLabel: labelOf(e.providerId, e.providerAccountId) } : {}),
    });
  }

  const index = buildModelIndex(pending, groupEntries);
  if (inst?.modelGroupId) {
    const [group] = await db.select().from(schema.modelGroups).where(and(eq(schema.modelGroups.id, inst.modelGroupId), eq(schema.modelGroups.userId, inst.userId))).limit(1);
    const parsed = groupComboSchema.array().safeParse(group?.routingCombos ?? []);
    if (parsed.success) for (const combo of parsed.data) {
      const targets = combo.targets.map(target => {
        const entry = groupEntries.find(entry => entry.id === target.entryId);
        const route = entry && pending.find(item => item.modelId === entry.modelId && item.providerId === entry.providerId && item.providerAccountId === entry.providerAccountId)?.entry;
        return route?.engineSelector ? { route, weight: target.weight } : null;
      }).filter((target): target is { route: ModelEntry; weight: number } => target !== null);
      // Routing rules serve chat; a model that also does something else takes part with its chat.
      const valid = targets.filter(target => target.route.kinds.includes("chat"));
      if (!valid.length) continue;
      const name = normalizeModelLookupKey(combo.name);
      if (index.routesByName.has(name) || isReservedModelAlias(combo.name)) continue;
      const id = groupComboId(inst.userId, inst.modelGroupId, combo.name);
      const entry: ModelEntry = { ...valid[0]!.route, displayName: combo.name, requestName: combo.name, live: valid.some(target => target.route.live !== false),
        kind: "chat", kinds: ["chat"], modelKinds: ["chat"], modelId: `combo/${id}`, catalogEntityId: null, engineSelector: `combo/${id}`,
        combo: { id, strategy: combo.strategy, targets: valid },
        contextWindow: valid.every(target => target.route.contextWindow !== null) ? Math.min(...valid.map(target => target.route.contextWindow!)) : null,
        maxOutput: valid.every(target => target.route.maxOutput !== null) ? Math.min(...valid.map(target => target.route.maxOutput!)) : null,
        inputPrice: null, outputPrice: null, nativeFormat: null, nativeEndpoint: null,
        wireCapabilities: undefined, capabilityEvidence: undefined,
        providerMethods: valid[0]!.route.providerMethods.filter(method => valid.every(target => target.route.providerMethods.includes(method))),
        capabilities: { ...valid[0]!.route.capabilities,
          vision: valid.every(target => target.route.capabilities.vision), tools: valid.some(target => target.route.capabilities.tools === false) ? false : valid.every(target => target.route.capabilities.tools === true) ? true : null } };
      index.routesByName.set(name, entry); index.advertisedModels.push(entry);
    }
  }
  instanceLookupCache.set(instanceId, { index, builtAt: Date.now() });
  return index;
}

async function getInstanceModelIndex(instanceId: string): Promise<InstanceModelIndex | null> {
  let cached = instanceLookupCache.get(instanceId);
  if (!cached || Date.now() - cached.builtAt > LOOKUP_TTL_MS) {
    await buildInstanceModelIndex(instanceId);
    cached = instanceLookupCache.get(instanceId);
  }
  return cached?.index ?? null;
}

// ── Direct model names ────────────────────────────────────────

export type DirectModelCandidate = {
  /** An existing row whose alias changes; it is left out of the names it is checked against. */
  id?: string;
  modelId: string;
  providerId: string;
  providerAccountId: string | null;
  alias: string | null;
  source: "custom" | "provider";
};

/**
 * The alias a direct model of a local instance can be stored with so that its public name is the instance's only
 * one: resolution would otherwise offer it under a label of its own, or leave it out. Group entries, routing rules
 * and the instance's other direct models count, switched off or not, so switching one on later cannot clash either.
 * A typed-in model without an alias whose name is taken is offered as "<name> (<label>)" (the account's or
 * provider's name); otherwise a taken name gives `null`. A route the group already offers is never offered twice, so
 * it needs no name of its own, unless another copy of the model from that provider has none either.
 */
export async function directModelAlias(
  instanceId: string,
  candidate: DirectModelCandidate,
  label: string | null,
): Promise<{ alias: string | null } | null> {
  const catalog = await getCatalogCache();
  const [inst] = await db.select({ modelGroupId: schema.instances.modelGroupId })
    .from(schema.instances).where(eq(schema.instances.id, instanceId)).limit(1);
  const [groupEntries, group, instanceModels] = await Promise.all([
    inst?.modelGroupId
      ? db.select({ modelId: schema.modelGroupEntries.modelId, providerId: schema.modelGroupEntries.providerId,
        providerAccountId: schema.modelGroupEntries.providerAccountId, alias: schema.modelGroupEntries.alias })
        .from(schema.modelGroupEntries).where(eq(schema.modelGroupEntries.groupId, inst.modelGroupId))
        .orderBy(asc(schema.modelGroupEntries.position), asc(schema.modelGroupEntries.createdAt), asc(schema.modelGroupEntries.id))
      : [],
    inst?.modelGroupId
      ? db.select({ routingCombos: schema.modelGroups.routingCombos }).from(schema.modelGroups)
        .where(eq(schema.modelGroups.id, inst.modelGroupId)).limit(1).then(rows => rows[0])
      : undefined,
    db.select({ id: schema.instanceModels.id, modelId: schema.instanceModels.modelId, providerId: schema.instanceModels.providerId,
      providerAccountId: schema.instanceModels.providerAccountId, alias: schema.instanceModels.alias, source: schema.instanceModels.source })
      .from(schema.instanceModels).where(eq(schema.instanceModels.instanceId, instanceId)).orderBy(asc(schema.instanceModels.id)),
  ]);

  const candidateRoute = modelRouteIdentity(candidate.modelId, candidate.providerId, candidate.providerAccountId);
  // Of the copies of one model from one provider and source, only one goes without an alias
  // (idx_instance_models_unnamed_route), even a copy the group offers already.
  const unnamedSibling = !candidate.alias && instanceModels.some(row => row.id !== candidate.id && !row.alias
    && row.modelId === candidate.modelId && row.providerId === candidate.providerId
    && (row.source === "provider") === (candidate.source === "provider"));
  if (!unnamedSibling && groupEntries.some(entry => modelRouteIdentity(entry.modelId, entry.providerId, entry.providerAccountId) === candidateRoute)) {
    return { alias: candidate.alias };
  }
  // The names as resolution offers them: a copy an older release stored under a taken name counts with its label.
  const others = instanceModels.filter(row => row.id !== candidate.id);
  const labelOf = await loadRouteLabels(others);
  const taken = new Set<string>();
  for (const route of instancePublicRoutes(groupEntries, others, catalog)) {
    const offered = route.kind === "group"
      ? { name: route.displayName }
      : offeredName({ ...route.row, displayName: route.displayName, clashLabel: labelOf(route.row.providerId, route.row.providerAccountId) }, taken);
    if ("name" in offered) taken.add(publicNameKey(offered.name, route.row.modelId));
  }
  const rules = groupComboSchema.array().safeParse(group?.routingCombos ?? []);
  if (rules.success) for (const rule of rules.data) taken.add(normalizeModelLookupKey(rule.name));
  const free = (displayName: string) => {
    const key = publicNameKey(displayName, candidate.modelId);
    return !taken.has(key) && !RESERVED_MODEL_ALIASES.has(key);
  };

  const name = directModelDisplayName(candidate, catalog);
  // An unnamed copy the group offers already is hidden from the names above, but it holds its name all the same.
  if (unnamedSibling) taken.add(publicNameKey(name, candidate.modelId));
  if (free(name)) return { alias: candidate.alias };
  if (candidate.source === "custom" && !candidate.alias && label) {
    const labelled = normalizeManualModelAlias(`${name} (${label})`);
    if (labelled && labelled.length <= 200 && free(labelled)) return { alias: labelled };
  }
  return null;
}

// ── Model Resolution (Display Name Lookup) ────────────────────

/** The name that means "the group's first model for the job of this route". */
const DEFAULT_NAME = "default";
export const isDefaultModel = (name: string | undefined) => !name?.trim() || normalizeModelLookupKey(name) === DEFAULT_NAME;

/**
 * The model a request names on a route that serves `kind`. On the chat routes that is a public name or a group role;
 * on the others `default` (or no name) is the first model of the group's list for that job, except for embeddings,
 * which have no default, and a model also answers to its provider's own id. A name that is only known for another job
 * gives that model, for the caller to be told what it is for. One that can answer now goes before one whose connection
 * is gone, which is given only when there is no other, for its error.
 */
export function findModel(index: InstanceModelIndex, modelInput: string | undefined, kind: ModelKind, allowed: (entry: ModelEntry) => boolean): ModelEntry | null {
  const key = normalizeModelLookupKey(modelInput?.trim() || DEFAULT_NAME);
  const named = index.routesByName.get(key);
  if (kind !== "chat") {
    const serving = index.advertisedModels.filter(entry => !entry.combo && entry.kinds.includes(kind) && allowed(entry));
    const first = (entries: ModelEntry[]) => entries.find(entry => entry.live !== false) ?? entries[0];
    if (key === DEFAULT_NAME) return kind === "embedding" ? null : first(serving) ?? null;
    const byOwnId = first(serving.filter(entry => normalizeModelLookupKey(entry.providerModelId) === key));
    const byName = named && serving.includes(named) ? named : undefined;
    const found = kind === "embedding" ? byOwnId ?? byName : byName ?? byOwnId;
    if (found) return found;
  }
  return named && allowed(named) ? named : null;
}

export async function resolveModel(modelInput: string | undefined, apiKey: ApiKeyContext["apiKey"], kind: ModelKind = "chat"): Promise<ModelEntry | null> {
  const index = await getInstanceModelIndex(apiKey.instanceId);
  return index && findModel(index, modelInput, kind, entry => isModelAllowed(apiKey.allowedModels, entry.modelId));
}

/** The models an app key may use and that a connection serves now (a route whose connection is gone is not listed). */
export async function listModelsForApiKey(apiKey: ApiKeyContext["apiKey"]): Promise<ModelEntry[]> {
  const index = await getInstanceModelIndex(apiKey.instanceId);
  if (!index) return [];
  return index.advertisedModels.filter((entry) => entry.live !== false && entry.kinds.length > 0 && isModelAllowed(apiKey.allowedModels, entry.modelId));
}
