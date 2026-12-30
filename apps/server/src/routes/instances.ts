import { Hono } from "hono";
import { nanoid } from "nanoid";
import { z } from "zod";
import { db, schema } from "../db";
import { eq, and, inArray, isNull, ne, sql } from "drizzle-orm";
import { authMiddleware, type AuthUser } from "../middleware/auth";
import { notTestInstance } from "../services/model-tests";
import { directModelAlias, invalidateModelResolutionCache, loadRouteLabels } from "../services/model-resolution";
import {
  isReservedModelAlias,
  normalizeManualModelAlias,
  reservedModelAliasMessage,
} from "../services/model-aliases";
import { validationErrorBody } from "../services/validation-errors";

const app = new Hono<{ Variables: { user: AuthUser } }>();

app.use("*", authMiddleware);
app.use("*", async (c, next) => {
  await next();
  if (c.req.method !== "GET" && c.res.status < 400) invalidateModelResolutionCache(c.req.param("id"));
});

// Verify an instance belongs to the authenticated user. Returns the row or null.
async function ownedInstance(instanceId: string, userId: string) {
  const [inst] = await db
    .select({ id: schema.instances.id, origin: schema.instances.origin })
    .from(schema.instances)
    .where(and(eq(schema.instances.id, instanceId), eq(schema.instances.userId, userId)))
    .limit(1);
  return inst ?? null;
}

/** A model's account, when one is given, must be the caller's own active account of that provider: only such an
 *  account routes requests (the registry checks the same), so anything else is refused when the model is added. */
async function routableAccount(accountId: string, providerId: string, userId: string) {
  const [account] = await db.select({ id: schema.providerAccounts.id }).from(schema.providerAccounts).where(and(
    eq(schema.providerAccounts.id, accountId),
    eq(schema.providerAccounts.userId, userId),
    eq(schema.providerAccounts.providerId, providerId),
    eq(schema.providerAccounts.status, "active"),
  )).limit(1);
  return Boolean(account);
}
const accountUnavailable = { error: "Choose one of your active accounts of this provider", code: "provider_account_unavailable" } as const;

/** An instance has a model once per provider and account (instance_models_route_unique): the same model from two
 *  custom endpoints of one kind is two rows, a second add through the same account or provider is refused. */
function modelAlreadyAdded(providerAccountId: string | null) {
  return {
    error: providerAccountId ? "This model is already added from this account" : "This model is already added from this provider",
    code: "instance_model_exists",
  } as const;
}
function sameRoute(instanceId: string, modelId: string, providerId: string, providerAccountId: string | null) {
  return and(
    eq(schema.instanceModels.instanceId, instanceId),
    eq(schema.instanceModels.modelId, modelId),
    eq(schema.instanceModels.providerId, providerId),
    providerAccountId ? eq(schema.instanceModels.providerAccountId, providerAccountId) : isNull(schema.instanceModels.providerAccountId),
  );
}
const nameInUse = { error: "Another model of this app already has this name", code: "model_name_conflict" } as const;

async function routeLabel(providerId: string, providerAccountId: string | null) {
  return (await loadRouteLabels([{ providerId, providerAccountId }]))(providerId, providerAccountId);
}

/** One writer of an instance's direct models at a time, so two adds cannot both take a free name. */
async function lockInstanceModels(tx: { execute: typeof db.execute }, instanceId: string) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`pointer-instance-models:${instanceId}`}))`);
}

/** PostgreSQL's unique_violation, also when the query builder wraps the driver's error. */
function isUniqueViolation(error: unknown) {
  for (let current = error, depth = 0; current && typeof current === "object" && depth < 4; depth += 1) {
    if ((current as { code?: unknown }).code === "23505") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

function normalizedInstanceAlias(value: unknown) {
  if (value != null && typeof value !== "string") {
    return { error: "alias must be a string or null", code: "invalid_model_alias" as const };
  }
  if (typeof value === "string" && value.length > 200) {
    return { error: "alias must be at most 200 characters", code: "invalid_model_alias" as const };
  }
  const normalized = normalizeManualModelAlias(value as string | null | undefined);
  return isReservedModelAlias(normalized)
    ? { error: reservedModelAliasMessage(), code: "reserved_model_alias" as const }
    : { value: normalized };
}

// GET /api/instances
app.get("/", async (c) => {
  const user = c.get("user");
  const includeArchived = c.req.query("includeArchived") === "true";
  const rows = await db
    .select()
    .from(schema.instances)
    .where(
      and(
        eq(schema.instances.userId, user.id), notTestInstance,
        ...(includeArchived ? [] : [ne(schema.instances.state, "archived")])
      )
    );
  const managedRows = rows.length
    ? await db
        .select({
          instanceId: schema.managedAppInstallations.instanceId,
          externalInstallationId: schema.managedAppInstallations.externalInstallationId,
          appId: schema.managedAppInstallations.appId,
          displayName: schema.managedAppInstallations.displayName,
          state: schema.managedAppInstallations.state,
        })
        .from(schema.managedAppInstallations)
        .where(inArray(schema.managedAppInstallations.instanceId, rows.map((row) => row.id)))
    : [];
  const managedByInstance = new Map(
    managedRows.map((row) => [row.instanceId, row])
  );
  return c.json(rows.map((row) => ({
    ...row,
    managedApplication: managedByInstance.get(row.id) ?? null,
  })));
});

// POST /api/instances
app.post("/", async (c) => {
  const user = c.get("user");
  const body = await c.req.json();
  const id = `inst_${nanoid(12)}`;

  // If no modelGroupId specified, default to user's default group
  let modelGroupId = body.modelGroupId ?? null;
  if (!modelGroupId) {
    const [defaultGroup] = await db
      .select({ id: schema.modelGroups.id })
      .from(schema.modelGroups)
      .where(and(eq(schema.modelGroups.userId, user.id), eq(schema.modelGroups.isDefault, true)))
      .limit(1);
    if (defaultGroup) modelGroupId = defaultGroup.id;
  } else {
    const [ownedGroup] = await db
      .select({ id: schema.modelGroups.id })
      .from(schema.modelGroups)
      .where(and(
        eq(schema.modelGroups.id, modelGroupId),
        eq(schema.modelGroups.userId, user.id),
      ))
      .limit(1);
    if (!ownedGroup) return c.json({ error: "Group not found", code: "group_not_found" }, 404);
  }

  await db.insert(schema.instances).values({
    id,
    userId: user.id,
    name: body.name || "New Instance",
    icon: body.icon || "{}",
    color: body.color || "#3B82F6",
    modelGroupId,
  });

  return c.json({ id }, 201);
});

// GET /api/instances/:id
app.get("/:id", async (c) => {
  const user = c.get("user");
  const [inst] = await db
    .select()
    .from(schema.instances)
    .where(and(eq(schema.instances.id, c.req.param("id")), eq(schema.instances.userId, user.id)))
    .limit(1);
  if (!inst) return c.json({ error: "Not found" }, 404);

  const models = await db
    .select()
    .from(schema.instanceModels)
    .where(eq(schema.instanceModels.instanceId, inst.id));

  const keys = await db
    .select({
      id: schema.apiKeys.id,
      name: schema.apiKeys.name,
      keyPreview: schema.apiKeys.keyPreview,
      allowedModels: schema.apiKeys.allowedModels,
      fallbackProviderId: schema.apiKeys.fallbackProviderId,
      createdAt: schema.apiKeys.createdAt,
      lastUsed: schema.apiKeys.lastUsed,
      requestCount: schema.apiKeys.requestCount,
      revoked: schema.apiKeys.revoked,
    })
    .from(schema.apiKeys)
    .where(eq(schema.apiKeys.instanceId, inst.id));

  const [managedApplication] = inst.origin === "managed"
    ? await db
        .select({
          externalInstallationId: schema.managedAppInstallations.externalInstallationId,
          appId: schema.managedAppInstallations.appId,
          displayName: schema.managedAppInstallations.displayName,
          state: schema.managedAppInstallations.state,
        })
        .from(schema.managedAppInstallations)
        .where(eq(schema.managedAppInstallations.instanceId, inst.id))
        .limit(1)
    : [];

  // Fetch group entries if linked
  let groupEntries: any[] = [];
  if (inst.modelGroupId) {
    groupEntries = await db
      .select()
      .from(schema.modelGroupEntries)
      .where(eq(schema.modelGroupEntries.groupId, inst.modelGroupId));
  }

  // Screens name a provider by its own name ("openrouter"), never by its opaque row id.
  const providerIds = [...new Set([...models, ...groupEntries].map((row: { providerId: string }) => row.providerId))];
  const providerNames = new Map(providerIds.length
    ? (await db.select({ id: schema.providers.id, name: schema.providers.name }).from(schema.providers)
      .where(inArray(schema.providers.id, providerIds))).map((row) => [row.id, row.name])
    : []);
  // A model or group entry served through one account (a custom endpoint has its address there) also names that account, as the
  // accounts list does: the person's nickname, else the provider's name and the end of the account id.
  const accountIds = [...new Set([...models, ...groupEntries].map((row: { providerAccountId?: string | null }) => row.providerAccountId)
    .filter((id): id is string => Boolean(id)))];
  const accountNames = new Map(accountIds.length
    ? (await db.select({ id: schema.providerAccounts.id, nickname: schema.providerAccounts.nickname, providerName: schema.providers.name })
      .from(schema.providerAccounts).innerJoin(schema.providers, eq(schema.providers.id, schema.providerAccounts.providerId))
      .where(and(inArray(schema.providerAccounts.id, accountIds), eq(schema.providerAccounts.userId, user.id))))
      .map((row) => [row.id, row.nickname || `${row.providerName} · ${row.id.slice(-6)}`])
    : []);
  const named = <T extends { providerId: string; providerAccountId?: string | null }>(row: T) => ({
    ...row,
    providerName: providerNames.get(row.providerId) ?? null,
    providerAccountName: row.providerAccountId ? accountNames.get(row.providerAccountId) ?? null : null,
  });

  return c.json({
    ...inst,
    models: models.map(named),
    keys,
    groupEntries: groupEntries.map(named),
    managedApplication: managedApplication ?? null,
  });
});

// PUT /api/instances/:id
app.put("/:id", async (c) => {
  const user = c.get("user");
  const instance = await ownedInstance(c.req.param("id"), user.id);
  if (!instance) return c.json({ error: "Not found" }, 404);
  if (instance.origin === "managed") {
    return c.json({ error: "Managed instances require the lifecycle API", code: "managed_resource_protected" }, 409);
  }
  const body = await c.req.json();
  const updates: Record<string, any> = { updatedAt: new Date() };
  if (body.name !== undefined) updates.name = body.name;
  if (body.icon !== undefined) updates.icon = body.icon;
  if (body.color !== undefined) updates.color = body.color;
  if (body.modelGroupId !== undefined) {
    if (body.modelGroupId !== null) {
      const [ownedGroup] = await db
        .select({ id: schema.modelGroups.id })
        .from(schema.modelGroups)
        .where(and(
          eq(schema.modelGroups.id, body.modelGroupId),
          eq(schema.modelGroups.userId, user.id),
        ))
        .limit(1);
      if (!ownedGroup) return c.json({ error: "Group not found", code: "group_not_found" }, 404);
    }
    updates.modelGroupId = body.modelGroupId;
  }

  await db
    .update(schema.instances)
    .set(updates)
    .where(and(eq(schema.instances.id, c.req.param("id")), eq(schema.instances.userId, user.id)));
  return c.json({ updated: true });
});

// DELETE /api/instances/:id
app.delete("/:id", async (c) => {
  const user = c.get("user");
  const instanceId = c.req.param("id");
  const instance = await ownedInstance(instanceId, user.id);
  if (!instance) return c.json({ error: "Not found" }, 404);
  if (instance.origin === "managed") {
    return c.json({ error: "Managed instances require the lifecycle API", code: "managed_resource_protected" }, 409);
  }
  await db.transaction(async (tx) => {
    const keyRows = await tx
      .select({ id: schema.apiKeys.id })
      .from(schema.apiKeys)
      .where(eq(schema.apiKeys.instanceId, instanceId));
    if (keyRows.length > 0) {
      await tx
        .update(schema.usageLogs)
        .set({ apiKeyId: null })
        .where(inArray(schema.usageLogs.apiKeyId, keyRows.map((key) => key.id)));
    }
    await tx
      .delete(schema.instances)
      .where(and(eq(schema.instances.id, instanceId), eq(schema.instances.userId, user.id)));
  });
  return c.json({ deleted: true });
});

// ── Instance Models ───────────────────────────────────────────
// Divergence from v05: these sub-routes verify instance ownership before
// mutating instance_models. v05 omitted the check on POST/PUT/DELETE models,
// which let any authenticated user edit another user's instance models.

// POST /api/instances/:id/models — add a custom model
app.post("/:id/models", async (c) => {
  const user = c.get("user");
  const instanceId = c.req.param("id");
  const instance = await ownedInstance(instanceId, user.id);
  if (!instance) return c.json({ error: "Not found" }, 404);
  if (instance.origin === "managed") return c.json({ error: "Managed instances require the lifecycle API", code: "managed_resource_protected" }, 409);

  const body = await c.req.json();
  if (!body.modelId || !body.providerId) {
    return c.json({ error: "modelId and providerId are required" }, 400);
  }
  const alias = normalizedInstanceAlias(body.alias);
  if ("error" in alias) return c.json(alias, 400);
  if (body.providerAccountId != null && (typeof body.providerAccountId !== "string"
    || !await routableAccount(body.providerAccountId, String(body.providerId), user.id))) return c.json(accountUnavailable, 400);
  const id = nanoid();
  const providerAccountId: string | null = body.providerAccountId ?? null;
  const [existing] = await db.select({ id: schema.instanceModels.id }).from(schema.instanceModels)
    .where(sameRoute(instanceId, String(body.modelId), String(body.providerId), providerAccountId)).limit(1);
  if (existing) return c.json(modelAlreadyAdded(providerAccountId), 409);

  const label = await routeLabel(String(body.providerId), providerAccountId);
  try {
    const added = await db.transaction(async (tx) => {
      await lockInstanceModels(tx, instanceId);
      const named = await directModelAlias(instanceId, {
        modelId: String(body.modelId), providerId: String(body.providerId), providerAccountId, alias: alias.value,
        source: body.source === "provider" ? "provider" : "custom",
      }, label);
      if (!named) return false;

      // If setting as default, clear other defaults for this model
      if (body.isDefault) {
        await tx
          .update(schema.instanceModels)
          .set({ isDefault: false })
          .where(and(eq(schema.instanceModels.instanceId, instanceId), eq(schema.instanceModels.modelId, body.modelId)));
      }

      await tx.insert(schema.instanceModels).values({
        id,
        instanceId,
        modelId: body.modelId,
        providerId: body.providerId,
        providerAccountId,
        enabled: body.enabled ?? true,
        isDefault: body.isDefault ?? false,
        priority: body.priority ?? 0,
        alias: named.alias,
        source: body.source ?? "custom",
      });
      return true;
    });
    if (!added) return c.json(nameInUse, 409);
  } catch (error) {
    // Two adds at once: the second one meets the unique key.
    if (isUniqueViolation(error)) return c.json(modelAlreadyAdded(providerAccountId), 409);
    throw error;
  }

  return c.json({ id }, 201);
});

// PUT /api/instances/:id/models/:mid — update alias/priority/enabled
app.put("/:id/models/:mid", async (c) => {
  const user = c.get("user");
  const instanceId = c.req.param("id");
  const instance = await ownedInstance(instanceId, user.id);
  if (!instance) return c.json({ error: "Not found" }, 404);
  if (instance.origin === "managed") return c.json({ error: "Managed instances require the lifecycle API", code: "managed_resource_protected" }, 409);

  const body = await c.req.json();
  const updates: Record<string, any> = {};
  if (body.alias !== undefined) {
    const alias = normalizedInstanceAlias(body.alias);
    if ("error" in alias) return c.json(alias, 400);
    updates.alias = alias.value;
  }
  if (body.priority !== undefined) updates.priority = body.priority;
  if (body.enabled !== undefined) updates.enabled = body.enabled;

  if (Object.keys(updates).length > 0) {
    const renamed = await db.transaction(async (tx) => {
      const row = and(eq(schema.instanceModels.id, c.req.param("mid")), eq(schema.instanceModels.instanceId, instanceId));
      if (body.alias !== undefined) {
        await lockInstanceModels(tx, instanceId);
        const [current] = await tx.select().from(schema.instanceModels).where(row).limit(1);
        // A new name must stay the instance's only one; no other name is made up for it here.
        if (current && current.alias !== updates.alias && !await directModelAlias(instanceId, {
          id: current.id, modelId: current.modelId, providerId: current.providerId, providerAccountId: current.providerAccountId,
          alias: updates.alias, source: current.source === "provider" ? "provider" : "custom",
        }, null)) return false;
      }
      await tx.update(schema.instanceModels).set(updates).where(row);
      return true;
    }).catch((error: unknown) => {
      // Another copy of the model has no name either (idx_instance_models_unnamed_route).
      if (isUniqueViolation(error)) return false;
      throw error;
    });
    if (!renamed) return c.json(nameInUse, 409);
  }
  return c.json({ updated: true });
});

// DELETE /api/instances/:id/models/:mid
app.delete("/:id/models/:mid", async (c) => {
  const user = c.get("user");
  const instanceId = c.req.param("id");
  const instance = await ownedInstance(instanceId, user.id);
  if (!instance) return c.json({ error: "Not found" }, 404);
  if (instance.origin === "managed") return c.json({ error: "Managed instances require the lifecycle API", code: "managed_resource_protected" }, 409);

  await db
    .delete(schema.instanceModels)
    .where(and(eq(schema.instanceModels.id, c.req.param("mid")), eq(schema.instanceModels.instanceId, instanceId)));
  return c.json({ deleted: true });
});

// ── Batch provider-models ────────────────────────────────────

const batchProviderModelsSchema = z.object({
  providerId: z.string().min(1),
  providerAccountId: z.string().min(1).optional(),
  models: z.array(z.string().min(1)),
});

// POST /api/instances/:id/provider-models — batch add provider-toggled models
app.post("/:id/provider-models", async (c) => {
  const user = c.get("user");
  const instanceId = c.req.param("id");
  const body = batchProviderModelsSchema.safeParse(await c.req.json());
  if (!body.success) return c.json(validationErrorBody(body.error), 400);

  const instance = await ownedInstance(instanceId, user.id);
  if (!instance) return c.json({ error: "Not found" }, 404);
  if (instance.origin === "managed") return c.json({ error: "Managed instances require the lifecycle API", code: "managed_resource_protected" }, 409);
  if (body.data.providerAccountId && !await routableAccount(body.data.providerAccountId, body.data.providerId, user.id)) {
    return c.json(accountUnavailable, 400);
  }

  // A model already on the instance from this provider and account is left as it is, and another account's is not
  // touched; only rows actually written are counted. Switched-on models are named `provider/model`, so the same
  // model from a second account of one provider would take a name in use: it is listed in `nameInUse` instead
  // (POST /:id/models adds it under a name of its own).
  const providerAccountId = body.data.providerAccountId ?? null;
  const result = await db.transaction(async (tx) => {
    await lockInstanceModels(tx, instanceId);
    const rows = [];
    const nameTaken: string[] = [];
    for (const modelId of new Set(body.data.models)) {
      const [existing] = await tx.select({ id: schema.instanceModels.id }).from(schema.instanceModels)
        .where(sameRoute(instanceId, modelId, body.data.providerId, providerAccountId)).limit(1);
      if (existing) continue;
      if (!await directModelAlias(instanceId, { modelId, providerId: body.data.providerId, providerAccountId, alias: null, source: "provider" }, null)) {
        nameTaken.push(modelId);
        continue;
      }
      rows.push({
        id: nanoid(), instanceId, modelId, providerId: body.data.providerId, providerAccountId,
        enabled: true, isDefault: false, priority: 0, source: "provider",
      });
    }
    const inserted = rows.length === 0 ? [] : await tx.insert(schema.instanceModels).values(rows)
      .onConflictDoNothing().returning({ id: schema.instanceModels.id });
    return { added: inserted.length, nameInUse: nameTaken };
  });

  return c.json(result);
});

// DELETE /api/instances/:id/provider-models — batch remove provider models
app.delete("/:id/provider-models", async (c) => {
  const user = c.get("user");
  const instanceId = c.req.param("id");
  const body = await c.req.json();
  const providerId = body.providerId;
  if (!providerId) return c.json({ error: "providerId required" }, 400);

  const instance = await ownedInstance(instanceId, user.id);
  if (!instance) return c.json({ error: "Not found" }, 404);
  if (instance.origin === "managed") return c.json({ error: "Managed instances require the lifecycle API", code: "managed_resource_protected" }, 409);

  const conditions = [
    eq(schema.instanceModels.instanceId, instanceId),
    eq(schema.instanceModels.providerId, providerId),
  ];
  // With providerAccountId, only that account's models go (null: the models added without an account); without it,
  // every account's, as before.
  if (body.providerAccountId !== undefined) {
    if (body.providerAccountId !== null && (typeof body.providerAccountId !== "string" || !body.providerAccountId)) {
      return c.json({ error: "providerAccountId must be an account id or null", code: "invalid_provider_account" }, 400);
    }
    conditions.push(body.providerAccountId === null
      ? isNull(schema.instanceModels.providerAccountId)
      : eq(schema.instanceModels.providerAccountId, body.providerAccountId));
  }
  if (body.models?.length) {
    conditions.push(inArray(schema.instanceModels.modelId, body.models));
  }

  const toRemove = await db
    .select({ id: schema.instanceModels.id })
    .from(schema.instanceModels)
    .where(and(...conditions));
  const ids = toRemove.map((r) => r.id);
  if (ids.length > 0) {
    await db.delete(schema.instanceModels).where(inArray(schema.instanceModels.id, ids));
  }
  return c.json({ removed: ids.length });
});

export default app;
