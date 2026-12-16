import type postgres from "postgres";

type Sql = postgres.Sql | postgres.TransactionSql;

/**
 * Changes to schema version 1 that every release reading schema 1 can run with. A numbered migration would raise the
 * recorded version, and an older Pointer (after a System rollback, or a backup restored into it) refuses a newer
 * version; these keep version 1. Each one is idempotent: `applied` reads the catalogue, `apply` runs only when it is
 * not, and the migration runner calls them on every run, so a database restored from an older backup gets them too.
 * An amendment may only relax or add what older code tolerates: it never removes a column, a table or a meaning.
 */
export interface SchemaAmendment {
  name: string;
  applied(sql: Sql): Promise<boolean>;
  apply(sql: Sql): Promise<void>;
}

/** An instance has one row per model, provider and account: the same model from two custom endpoints of one kind
 *  (two accounts of `custom-openai-compatible`) is two rows. Rows without an account keep one per provider
 *  (NULLS NOT DISTINCT). It replaces the unique index on (instance, model, provider).
 *
 *  Of the copies of one model from one provider, added by hand or switched on from the provider's list, only one may
 *  be stored without an alias: the others need a name of their own, which this release gives them ("<name>
 *  (<account>)"). A release before this one names no copy, so after a System rollback it is refused a second copy as
 *  the old index refused it, instead of storing two models under one name, which its model list cannot serve. */
export const INSTANCE_MODEL_ROUTE_CONSTRAINT = "instance_models_route_unique";
export const INSTANCE_MODEL_UNNAMED_INDEX = "idx_instance_models_unnamed_route";
const LEGACY_INSTANCE_MODEL_INDEX = "idx_instance_model_provider";

const instanceModelRoutes: SchemaAmendment = {
  name: "instance_models_route_unique",
  async applied(sql) {
    const [row] = await sql<{ route: boolean; unnamed: boolean; legacy: boolean }[]>`
      SELECT
        EXISTS (
          SELECT 1 FROM pg_constraint
           WHERE conname = ${INSTANCE_MODEL_ROUTE_CONSTRAINT}
             AND conrelid = to_regclass(current_schema() || '.instance_models')
        ) AS route,
        to_regclass(current_schema() || '.' || ${INSTANCE_MODEL_UNNAMED_INDEX}) IS NOT NULL AS unnamed,
        to_regclass(current_schema() || '.' || ${LEGACY_INSTANCE_MODEL_INDEX}) IS NOT NULL AS legacy
    `;
    return Boolean(row?.route) && Boolean(row?.unnamed) && !row?.legacy;
  },
  async apply(sql) {
    // The old index made (instance, model, provider) unique, so no existing rows can break the wider key or the
    // partial one; the partial one is made before the old index goes, in the same transaction.
    await sql.unsafe(`
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1 FROM pg_constraint
           WHERE conname = '${INSTANCE_MODEL_ROUTE_CONSTRAINT}'
             AND conrelid = to_regclass(current_schema() || '.instance_models')
        ) THEN
          ALTER TABLE instance_models ADD CONSTRAINT ${INSTANCE_MODEL_ROUTE_CONSTRAINT}
            UNIQUE NULLS NOT DISTINCT (instance_id, model_id, provider_id, provider_account_id);
        END IF;
        IF to_regclass(current_schema() || '.${INSTANCE_MODEL_UNNAMED_INDEX}') IS NULL THEN
          CREATE UNIQUE INDEX ${INSTANCE_MODEL_UNNAMED_INDEX} ON instance_models
            (instance_id, model_id, provider_id, (coalesce(source, 'custom'))) WHERE alias IS NULL;
        END IF;
        IF to_regclass(current_schema() || '.${LEGACY_INSTANCE_MODEL_INDEX}') IS NOT NULL THEN
          DROP INDEX ${LEGACY_INSTANCE_MODEL_INDEX};
        END IF;
      END
      $$;
    `);
  },
};

/** The tables of app providers (Market apps that serve AI models; db/schema.ts). New tables only: an older release
 *  reading schema 1 never names them, and a database restored into one keeps them unused. */
export const APP_PROVIDER_TABLES = ["managed_app_providers", "managed_app_provider_people"] as const;

const appProviders: SchemaAmendment = {
  name: "managed_app_providers",
  async applied(sql) {
    const [row] = await sql<{ providers: boolean; people: boolean }[]>`
      SELECT to_regclass(current_schema() || '.managed_app_providers') IS NOT NULL AS providers,
             to_regclass(current_schema() || '.managed_app_provider_people') IS NOT NULL AS people
    `;
    return Boolean(row?.providers) && Boolean(row?.people);
  },
  async apply(sql) {
    await sql.unsafe(`
      CREATE TABLE IF NOT EXISTS managed_app_providers (
        id text PRIMARY KEY,
        integration_id text NOT NULL REFERENCES platform_integrations(id) ON DELETE RESTRICT,
        external_id text NOT NULL,
        engine_name text NOT NULL,
        name text NOT NULL,
        icon text,
        config jsonb NOT NULL,
        secret text,
        config_hash text NOT NULL,
        state text NOT NULL,
        revision integer DEFAULT 1 NOT NULL,
        model_ids jsonb,
        models_hash text,
        models_read_at timestamp with time zone,
        created_at timestamp with time zone DEFAULT now() NOT NULL,
        updated_at timestamp with time zone DEFAULT now() NOT NULL,
        deleted_at timestamp with time zone,
        CONSTRAINT managed_app_providers_state_check CHECK (state IN ('running', 'stopped'))
      );
      CREATE UNIQUE INDEX IF NOT EXISTS idx_managed_app_providers_external ON managed_app_providers (integration_id, external_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_managed_app_providers_engine ON managed_app_providers (engine_name);
      CREATE TABLE IF NOT EXISTS managed_app_provider_people (
        provider_id text NOT NULL REFERENCES managed_app_providers(id) ON DELETE CASCADE,
        user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        wanted boolean DEFAULT true NOT NULL,
        paused boolean DEFAULT false NOT NULL,
        pick text,
        picked text,
        applied text,
        refresh_models boolean DEFAULT false NOT NULL,
        attempts integer DEFAULT 0 NOT NULL,
        next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
        created_at timestamp with time zone DEFAULT now() NOT NULL,
        updated_at timestamp with time zone DEFAULT now() NOT NULL,
        CONSTRAINT managed_app_provider_people_pkey PRIMARY KEY (provider_id, user_id),
        CONSTRAINT managed_app_provider_people_pick_check CHECK (pick IS NULL OR pick IN ('pending', 'none', 'done'))
      );
      CREATE INDEX IF NOT EXISTS idx_managed_app_provider_people_user ON managed_app_provider_people (user_id);
    `);
  },
};

export const SCHEMA_AMENDMENTS: readonly SchemaAmendment[] = [instanceModelRoutes, appProviders];

export async function pendingSchemaAmendments(sql: Sql, amendments: readonly SchemaAmendment[] = SCHEMA_AMENDMENTS) {
  const pending: SchemaAmendment[] = [];
  for (const amendment of amendments) if (!await amendment.applied(sql)) pending.push(amendment);
  return pending;
}
