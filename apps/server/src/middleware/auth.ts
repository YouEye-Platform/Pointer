import { and, eq, sql } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import * as jose from "jose";
import { nanoid } from "nanoid";
import { config } from "../config";
import { db, schema } from "../db";
import { loadManagedIntegration } from "../services/managed-platform";
import { platformError } from "../services/platform-errors";

if (!process.env.JWT_SECRET) {
  throw new Error("JWT_SECRET is required");
}
const JWT_SECRET = new TextEncoder().encode(process.env.JWT_SECRET);

export const POINTER_PERMISSIONS = [
  "management.read",
  "providers.manage",
  "groups.manage",
  "applications.provision",
  "usage.read",
  "settings.manage",
  "test.inference",
] as const;
export type PointerPermission = (typeof POINTER_PERMISSIONS)[number];

export type ManagementPrincipal = {
  ownerUserId: string;
  id: string;
  email: string | null;
  name: string;
  mode: "local" | "managed";
  role: "admin" | "user";
  permissions: string[];
  integrationId?: string;
  // Managed lifecycle requests retain service authority while carrying the
  // exact YouEye actor whose model groups may route an application instance.
  actorUserId?: string;
  actor?: {
    issuer: string;
    subject: string;
    displayName?: string;
  };
  requestId: string;
  assertionJti?: string;
  assertionExpiresAt?: number;
};

// Kept as a compatibility alias while existing domain routes move from user.id
// to the explicit ownerUserId authority.
export type AuthUser = ManagementPrincipal;

export type LocalAuthIdentity = {
  id: string;
  email: string;
  name: string;
  role: string;
};

export async function signJwt(user: LocalAuthIdentity): Promise<string> {
  return new jose.SignJWT({
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(JWT_SECRET);
}

export async function verifyJwt(token: string): Promise<ManagementPrincipal | null> {
  try {
    const { payload } = await jose.jwtVerify(token, JWT_SECRET, {
      algorithms: ["HS256"],
    });
    const userId = payload.sub;
    if (!userId) return null;
    const [row] = await db
      .select({
        id: schema.users.id,
        email: schema.users.email,
        name: schema.users.name,
        role: schema.users.role,
        kind: schema.users.kind,
        state: schema.users.state,
      })
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .limit(1);
    if (
      !row
      || row.kind !== "local"
      || row.state !== "active"
      || !row.email
      || (row.role !== "admin" && row.role !== "user")
    ) {
      return null;
    }
    return {
      ownerUserId: row.id,
      id: row.id,
      email: row.email,
      name: row.name,
      mode: "local",
      role: row.role,
      permissions: ["*"],
      requestId: "",
    };
  } catch {
    return null;
  }
}

type PlatformClaims = {
  issuer: string;
  subject: string;
  jti: string;
  issuedAt: number;
  expiresAt: number;
  permissions: PointerPermission[];
  pointerAdmin: boolean;
  ownerScope: "service" | "actor";
  actor: {
    issuer: string;
    subject: string;
    displayName?: string;
  };
};

type AuthFailure =
  | "missing_assertion" | "invalid_assertion" | "key_fetch_failed" | "key_fetch_timeout"
  | "signature" | "expired" | "issuer_mismatch" | "subject_mismatch" | "audience_mismatch"
  | "integration_inactive" | "actor_inactive" | "database_error" | "replayed" | "actor_scope";

class PlatformAuthFailure extends Error {
  constructor(readonly reason: AuthFailure) { super(reason); }
}

function keyFetchReason(error: unknown) {
  return error instanceof jose.errors.JWKSTimeout ? "key_fetch_timeout" : "key_fetch_failed";
}

type PlatformKeyOptions = { jwksUrl: string; jwksCooldownSeconds: number; jwksCacheSeconds: number; timeoutMs?: number };

/** YouEye ID's signing keys: one cache for the warm-up and for every request. */
export function createPlatformKeys(options: PlatformKeyOptions) {
  const keys = jose.createRemoteJWKSet(new URL(options.jwksUrl), {
    cooldownDuration: options.jwksCooldownSeconds * 1000,
    cacheMaxAge: options.jwksCacheSeconds * 1000,
    timeoutDuration: options.timeoutMs ?? 5_000,
    // Keep a stalled response body under the same deadline. JOSE reports JSON parse errors generically,
    // so read the body here where a timeout can still be distinguished from malformed JSON.
    [jose.customFetch]: async (url, options) => {
      try {
        const response = await fetch(url, options);
        if (response.status !== 200) {
          await response.body?.cancel().catch(() => undefined);
          return response;
        }
        return new Response(await response.arrayBuffer());
      } catch (error) {
        throw options.signal?.reason ?? error;
      }
    },
  });
  let warmedWithoutRequest = false;
  let missReload: Promise<void> | undefined;
  let missReloadFailed = false;

  /** Warm the cache. The listener can start while YouEye ID is coming up. */
  function warm() {
    let delay = 1_000;
    warmedWithoutRequest = true;
    async function read() {
      if (keys.fresh) return;
      try {
        await keys.reload();
      } catch (error) {
        console.warn(`[platform-auth] key warm-up: ${keyFetchReason(error)}`);
        setTimeout(() => {
          if (!keys.jwks()) void read();
        }, delay).unref();
        delay = Math.min(delay * 2, 60_000);
      }
    }
    void read();
  }

  async function readKey(header: Parameters<jose.JWTVerifyGetKey>[0], jws: Parameters<jose.JWTVerifyGetKey>[1]) {
    try {
      const key = await keys(header, jws);
      warmedWithoutRequest = false;
      return key;
    } catch (error) {
      if (!(error instanceof jose.errors.JWKSNoMatchingKey)
        || (!warmedWithoutRequest && !missReload && !missReloadFailed)) throw error;
      // One refresh if ID rotated after warm-up, before any request found a key. Later misses use JOSE's cooldown.
      // A refresh that failed says nothing about the key: this request's second try and the next request read again,
      // so the key is refused only by a list that was really read.
      warmedWithoutRequest = false;
      missReload ??= keys.reload()
        .then(() => { missReloadFailed = false; }, failure => { missReloadFailed = true; throw failure; })
        .finally(() => { missReload = undefined; });
      await missReload;
      return keys(header, jws);
    }
  }

  /** The key of an assertion, or the reason there is none: `signature` only when the keys were read. */
  const get: jose.JWTVerifyGetKey = async (header, jws) => {
    try {
      try {
        return await readKey(header, jws);
      } catch (error) {
        if (!(error instanceof jose.errors.JWKSTimeout)) throw error;
        // The first fetch may have raced YouEye ID's startup. JOSE joins concurrent fetches.
        return await readKey(header, jws);
      }
    } catch (error) {
      if (error instanceof jose.errors.JWKSNoMatchingKey || error instanceof jose.errors.JWKSMultipleMatchingKeys) {
        throw new PlatformAuthFailure("signature");
      }
      throw new PlatformAuthFailure(keyFetchReason(error));
    }
  };
  return { warm, get };
}

let platformKeys: ReturnType<typeof createPlatformKeys> | null = null;

function platformKeySet() {
  if (!config.platform) throw new Error("Managed platform configuration is unavailable");
  return platformKeys ??= createPlatformKeys(config.platform);
}

/** Warm the same cache used by request verification. */
export function warmPlatformKeys() {
  if (config.platform) platformKeySet().warm();
}

export async function verifyPlatformAssertionWithKeySet(
  token: string,
  keySet: jose.JWTVerifyGetKey
): Promise<PlatformClaims> {
  if (!config.platform) throw new Error("Managed platform configuration is unavailable");
  const platform = config.platform;
  const { payload } = await jose.jwtVerify(token, keySet, {
    issuer: platform.issuer,
    audience: platform.audience,
    algorithms: platform.signingAlgorithms,
    clockTolerance: platform.clockSkewSeconds,
    requiredClaims: ["sub", "iat", "exp", "jti", "act", "pointer_permissions", "pointer_admin"],
  });

  if (payload.sub !== platform.subject) throw new PlatformAuthFailure("subject_mismatch");
  if (
    typeof payload.iat !== "number"
    || typeof payload.exp !== "number"
    || typeof payload.jti !== "string"
    || payload.jti.length < 8
    || payload.jti.length > 200
  ) {
    throw new Error("Platform assertion identity is invalid");
  }
  if (payload.exp <= payload.iat || payload.exp - payload.iat > platform.maxAssertionLifetimeSeconds) {
    throw new Error("Platform assertion lifetime is invalid");
  }
  if (typeof payload.pointer_admin !== "boolean") throw new Error("Platform assertion role is invalid");
  const ownerScope = payload.pointer_owner_scope === "actor" ? "actor" : "service";
  if (payload.pointer_owner_scope !== undefined && payload.pointer_owner_scope !== "actor") {
    throw new Error("Platform assertion owner scope is invalid");
  }
  if (ownerScope === "service" && payload.pointer_admin !== true) {
    throw new Error("Service-scope platform assertions require administrator authority");
  }
  if (
    !Array.isArray(payload.pointer_permissions)
    || payload.pointer_permissions.length === 0
    || payload.pointer_permissions.some(
      (permission) =>
        typeof permission !== "string"
        || !POINTER_PERMISSIONS.includes(permission as PointerPermission)
    )
  ) {
    throw new Error("Platform assertion permissions are invalid");
  }
  const act = payload.act;
  if (
    !act
    || typeof act !== "object"
    || Array.isArray(act)
    || typeof (act as Record<string, unknown>).sub !== "string"
  ) {
    throw new Error("Platform assertion actor is invalid");
  }
  const actorSubject = (act as Record<string, unknown>).sub as string;
  const actorIssuer =
    typeof (act as Record<string, unknown>).iss === "string"
      ? ((act as Record<string, unknown>).iss as string)
      : platform.issuer;
  const displayName =
    typeof (act as Record<string, unknown>).name === "string"
      ? ((act as Record<string, unknown>).name as string)
      : undefined;
  if (
    actorSubject.length < 1
    || actorSubject.length > 300
    || actorIssuer.length < 1
    || actorIssuer.length > 500
    || (displayName && displayName.length > 200)
  ) {
    throw new Error("Platform assertion actor is invalid");
  }

  return {
    issuer: payload.iss!,
    subject: payload.sub,
    jti: payload.jti,
    issuedAt: payload.iat,
    expiresAt: payload.exp,
    permissions: [...new Set(payload.pointer_permissions as PointerPermission[])],
    pointerAdmin: payload.pointer_admin,
    ownerScope,
    actor: {
      issuer: actorIssuer,
      subject: actorSubject,
      ...(displayName ? { displayName } : {}),
    },
  };
}

export async function verifyPlatformAssertion(token: string): Promise<PlatformClaims> {
  return verifyPlatformAssertionWithKeySet(token, platformKeySet().get);
}

function assertionFailure(error: unknown): AuthFailure {
  if (error instanceof PlatformAuthFailure) return error.reason;
  if (error instanceof jose.errors.JWTExpired) return "expired";
  if (error instanceof jose.errors.JWTClaimValidationFailed) {
    if (error.claim === "iss") return "issuer_mismatch";
    if (error.claim === "aud") return "audience_mismatch";
    if (error.claim === "sub") return "subject_mismatch";
  }
  if (error instanceof jose.errors.JWSSignatureVerificationFailed || error instanceof jose.errors.JOSEAlgNotAllowed) {
    return "signature";
  }
  return "invalid_assertion";
}

function bearerToken(value: string | undefined) {
  return value?.startsWith("Bearer ") ? value.slice(7) : null;
}

function requestId(c: { get(name: "requestId"): string | undefined }) {
  return c.get("requestId") || `req_${nanoid(16)}`;
}

function isMutation(method: string) {
  return method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
}

function uniqueViolation(error: unknown) {
  const value = `${(error as any)?.code ?? ""} ${(error as any)?.cause?.code ?? ""}`;
  return value.includes("23505");
}

async function markAssertionUsed(integrationId: string, claims: PlatformClaims) {
  const jtiHash = await hashValue(claims.jti);
  await db.insert(schema.platformAssertionReplays).values({
    id: `rpl_${nanoid(16)}`,
    integrationId,
    jtiHash,
    expiresAt: new Date(claims.expiresAt * 1000),
  });
}

/**
 * The Pointer user of a YouEye ID person named by the platform (an app provider's people), made as their own first
 * management assertion would make it (with their "My models" group), so a person who never opened YouEye AI gets
 * what the platform gives them. An existing user is left as it is: their next assertion updates their name and role.
 */
export async function ensureExternalPerson(issuer: string, subject: string, displayName?: string): Promise<string> {
  const [existing] = await db.select({ id: schema.users.id }).from(schema.users).where(and(
    eq(schema.users.externalIssuer, issuer), eq(schema.users.externalSubject, subject),
  )).limit(1);
  if (existing) return existing.id;
  const user = await ensureExternalActor({ actor: { issuer, subject, displayName }, pointerAdmin: false },
    { requireActive: false, keepExisting: true });
  return user.id;
}

async function ensureExternalActor(
  claims: Pick<PlatformClaims, "actor" | "pointerAdmin">,
  options: { requireActive: boolean; keepExisting?: boolean }
) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`pointer-external:${claims.actor.issuer}:${claims.actor.subject}`}))`);
    const [existing] = await tx.select().from(schema.users).where(and(
      eq(schema.users.externalIssuer, claims.actor.issuer),
      eq(schema.users.externalSubject, claims.actor.subject),
    )).limit(1);
    const role = claims.pointerAdmin ? "admin" : "user";
    const name = claims.actor.displayName ?? "YouEye user";
    let user = existing;
    if (!user) {
      [user] = await tx.insert(schema.users).values({
        id: `ext_${nanoid(16)}`,
        kind: "external",
        email: null,
        name,
        passwordHash: null,
        role,
        externalIssuer: claims.actor.issuer,
        externalSubject: claims.actor.subject,
        state: "active",
      }).returning();
      await tx.insert(schema.modelGroups).values({
        id: `grp_${nanoid(12)}`,
        userId: user.id,
        name: "My models",
        isDefault: true,
        position: 0,
      });
    } else if (!options.keepExisting && (user.name !== name || user.role !== role)) {
      [user] = await tx.update(schema.users).set({ name, role, updatedAt: new Date() })
        .where(eq(schema.users.id, user.id)).returning();
    }
    if (!user || (options.requireActive && user.state !== "active")) {
      throw new PlatformAuthFailure("actor_inactive");
    }
    return user;
  });
}

export const platformAuthMiddleware = createMiddleware<{
  Variables: { user: AuthUser; requestId: string };
}>(async (c, next) => {
  if (c.get("user")) {
    await next();
    return;
  }
  const currentRequestId = requestId(c);
  if (config.mode !== "managed" || !config.platform) {
    return platformError(
      c,
      404,
      "managed_mode_required",
      "This platform API is unavailable in standalone mode"
    );
  }

  c.set("requestId", currentRequestId);
  const logRefusal = (reason: AuthFailure) => console.warn(`[platform-auth] ${reason} requestId=${currentRequestId}`);
  const refuse = (reason: AuthFailure) => {
    logRefusal(reason);
    if (reason === "database_error" || reason === "key_fetch_failed" || reason === "key_fetch_timeout") {
      return platformError(c, 503, "platform_auth_unavailable", "Platform authentication is temporarily unavailable", { retryable: true });
    }
    return platformError(c, 401, "platform_auth_invalid", reason === "missing_assertion"
      ? "Platform authentication is required" : "Platform authentication is invalid");
  };

  const token = bearerToken(c.req.header("Authorization"));
  if (!token) return refuse("missing_assertion");

  let claims: PlatformClaims;
  try {
    claims = await verifyPlatformAssertion(token);
  } catch (error) {
    return refuse(assertionFailure(error));
  }

  try {
    const integration = await loadManagedIntegration();
    if (!integration || integration.ownerKind !== "service" || integration.ownerState !== "active") {
      return refuse("integration_inactive");
    }
    if (integration.expectedIssuer !== claims.issuer) return refuse("issuer_mismatch");
    if (integration.expectedSubject !== claims.subject) return refuse("subject_mismatch");
    if (integration.expectedAudience !== config.platform.audience) return refuse("audience_mismatch");

    if (isMutation(c.req.method)) {
      try {
        await markAssertionUsed(integration.id, claims);
      } catch (error) {
        if (uniqueViolation(error)) {
          logRefusal("replayed");
          return platformError(
            c,
            409,
            "platform_assertion_replayed",
            "This mutation assertion has already been used"
          );
        }
        throw error;
      }
    }

    const lifecycleRoute = c.req.path === "/api/platform/v1" || c.req.path.startsWith("/api/platform/v1/");
    if (lifecycleRoute && claims.ownerScope === "actor") {
      logRefusal("actor_scope");
      return platformError(c, 403, "actor_scope_not_allowed", "Personal assertions cannot call platform lifecycle routes");
    }
    const actorUser = await ensureExternalActor(claims, {
      requireActive: claims.ownerScope === "actor",
    });
    const ownerUserId = claims.ownerScope === "actor"
      ? actorUser.id
      : integration.ownerUserId;
    const principal: ManagementPrincipal = {
      ownerUserId,
      id: ownerUserId,
      email: actorUser?.email ?? null,
      name: actorUser?.name ?? integration.ownerName,
      mode: "managed",
      role: actorUser ? (actorUser.role as "admin" | "user") : "admin",
      permissions: claims.permissions,
      integrationId: integration.id,
      actorUserId: actorUser.id,
      actor: claims.actor,
      requestId: currentRequestId,
      assertionJti: claims.jti,
      assertionExpiresAt: claims.expiresAt,
    };
    await db
      .update(schema.platformIntegrations)
      .set({ lastAuthenticatedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(schema.platformIntegrations.id, integration.id),
          eq(schema.platformIntegrations.state, "active")
        )
      );
    c.set("user", principal);
  } catch (error) {
    return refuse(error instanceof PlatformAuthFailure ? error.reason : "database_error");
  }
  await next();
});

export const authMiddleware = createMiddleware<{
  Variables: { user: AuthUser; requestId: string };
}>(async (c, next) => {
  if (c.get("user")) {
    await next();
    return;
  }
  if (config.mode === "managed") {
    return platformAuthMiddleware(c, next);
  }
  const token = bearerToken(c.req.header("Authorization"));
  if (!token) return c.json({ error: "Unauthorized" }, 401);
  const user = await verifyJwt(token);
  if (!user) return c.json({ error: "Invalid or expired token" }, 401);
  user.requestId = requestId(c);
  c.set("user", user);
  await next();
});

export const adminMiddleware = createMiddleware<{
  Variables: { user: AuthUser };
}>(async (c, next) => {
  const user = c.get("user");
  if (user.role !== "admin") {
    return user.mode === "managed"
      ? platformError(c, 403, "permission_denied", "Administrator permission is required")
      : c.json({ error: "Forbidden" }, 403);
  }
  await next();
});

export function requirePermission(permission: PointerPermission) {
  return createMiddleware<{ Variables: { user: AuthUser } }>(async (c, next) => {
    const user = c.get("user");
    if (
      user.mode === "managed"
      && !user.permissions.includes(permission)
      && !user.permissions.includes("*")
    ) {
      return platformError(c, 403, "permission_denied", "The required permission is missing");
    }
    await next();
  });
}

export async function hashValue(value: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Buffer.from(hash).toString("hex");
}

export async function hashPassword(password: string): Promise<string> {
  return Bun.password.hash(password, { algorithm: "bcrypt", cost: 10 });
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return Bun.password.verify(password, hash);
}
