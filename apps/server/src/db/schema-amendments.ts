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

/** One list per job in a model group: which jobs an entry does there, its voice, which jobs an app provider was
 *  considered for, and which apps built a search on an embedding model. New nullable columns and a table: an older
 *  release names its columns and never reads these. */
const groupJobs: SchemaAmendment = {
  name: "model_group_jobs",
  async applied(sql) {
    const [row] = await sql<{ columns: number; uses: boolean }[]>`
      SELECT (SELECT count(*)::int FROM information_schema.columns WHERE table_schema = current_schema()
                AND (table_name, column_name) IN (('model_group_entries', 'kinds'), ('model_group_entries', 'voice'),
                  ('managed_app_provider_people', 'filled'))) AS columns,
             to_regclass(current_schema() || '.embedding_uses') IS NOT NULL AS uses
    `;
    return row?.columns === 3 && row.uses;
  },
  async apply(sql) {
    await sql.unsafe(`
      ALTER TABLE model_group_entries ADD COLUMN IF NOT EXISTS kinds jsonb, ADD COLUMN IF NOT EXISTS voice text;
      ALTER TABLE managed_app_provider_people ADD COLUMN IF NOT EXISTS filled jsonb;
      CREATE TABLE IF NOT EXISTS embedding_uses (
        instance_id text NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
        provider_id text NOT NULL,
        model text NOT NULL,
        first_used_at timestamp with time zone DEFAULT now() NOT NULL,
        last_used_at timestamp with time zone DEFAULT now() NOT NULL,
        CONSTRAINT embedding_uses_pkey PRIMARY KEY (instance_id, provider_id, model)
      );
    `);
  },
};

/** Videos made by a server that answers only when they are finished (services/video-jobs.ts). A new table only: an
 *  older release never names it. */
const videoJobs: SchemaAmendment = {
  name: "video_jobs",
  async applied(sql) {
    const [row] = await sql<{ jobs: boolean }[]>`SELECT to_regclass(current_schema() || '.video_jobs') IS NOT NULL AS jobs`;
    return Boolean(row?.jobs);
  },
  async apply(sql) {
    await sql.unsafe(`
      CREATE TABLE IF NOT EXISTS video_jobs (
        id text PRIMARY KEY,
        user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        instance_id text NOT NULL REFERENCES instances(id) ON DELETE CASCADE,
        connection text NOT NULL,
        model text NOT NULL,
        style text NOT NULL,
        state text NOT NULL,
        seconds text,
        size text,
        file text,
        error text,
        created_at timestamp with time zone DEFAULT now() NOT NULL,
        finished_at timestamp with time zone,
        CONSTRAINT video_jobs_state_check CHECK (state IN ('waiting', 'in_progress', 'completed', 'failed'))
      );
      CREATE INDEX IF NOT EXISTS idx_video_jobs_created ON video_jobs (created_at);
    `);
  },
};

/** What a provider said about a connection's key (services/key-state.ts). A nullable column an older release never
 *  names. */
const keyStates: SchemaAmendment = {
  name: "provider_accounts_key_state",
  async applied(sql) {
    const [row] = await sql<{ present: boolean }[]>`
      SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema()
        AND table_name = 'provider_accounts' AND column_name = 'key_state') AS present`;
    return Boolean(row?.present);
  },
  async apply(sql) {
    await sql.unsafe("ALTER TABLE provider_accounts ADD COLUMN IF NOT EXISTS key_state text");
  },
};

/** What a request was for and how much of it (services/usage-amount.ts). Nullable columns an older release never
 *  names; its own rows read as chat. */
const usageKinds: SchemaAmendment = {
  name: "usage_logs_kind",
  async applied(sql) {
    const [row] = await sql<{ columns: number }[]>`
      SELECT count(*)::int AS columns FROM information_schema.columns WHERE table_schema = current_schema()
        AND table_name = 'usage_logs' AND column_name IN ('kind', 'unit', 'quantity')`;
    return row?.columns === 3;
  },
  async apply(sql) {
    await sql.unsafe(`ALTER TABLE usage_logs ADD COLUMN IF NOT EXISTS kind text, ADD COLUMN IF NOT EXISTS unit text,
      ADD COLUMN IF NOT EXISTS quantity numeric`);
  },
};

export const SCHEMA_AMENDMENTS: readonly SchemaAmendment[] = [instanceModelRoutes, appProviders, groupJobs, videoJobs, keyStates, usageKinds];

export async function pendingSchemaAmendments(sql: Sql, amendments: readonly SchemaAmendment[] = SCHEMA_AMENDMENTS) {
  const pending: SchemaAmendment[] = [];
  for (const amendment of amendments) if (!await amendment.applied(sql)) pending.push(amendment);
  return pending;
}
