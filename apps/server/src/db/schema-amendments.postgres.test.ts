import { describe, expect, test } from "bun:test";
import { createPostgresClient } from "./postgres-client";
import { INSTANCE_MODEL_ROUTE_CONSTRAINT, INSTANCE_MODEL_UNNAMED_INDEX, pendingSchemaAmendments, SCHEMA_AMENDMENTS } from "./schema-amendments";
import { assertCatalogPostgresTestDatabase } from "../services/catalog-postgres-test-safety";

const enabled = process.env.CATALOG_POSTGRES_TEST === "1";
const prefix = "schema-amendment-test";
const rolledBack = new Error("rolled back on purpose");

describe.skipIf(!enabled)("schema 1 amendments, PostgreSQL integration", () => {
  test("the migration runner left none pending, and applying again changes nothing", async () => {
    assertCatalogPostgresTestDatabase();
    const client = createPostgresClient(process.env.DATABASE_URL!, 1);
    try {
      expect(await pendingSchemaAmendments(client)).toEqual([]);
      const [version] = await client<{ version: number }[]>`SELECT max(version) AS version FROM pointer_schema_versions`;
      expect(Number(version?.version)).toBe(1);
      for (const amendment of SCHEMA_AMENDMENTS) await amendment.apply(client);
      expect(await pendingSchemaAmendments(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test("a schema 1 database from an older release keeps its rows and takes one model per account", async () => {
    assertCatalogPostgresTestDatabase();
    const client = createPostgresClient(process.env.DATABASE_URL!, 1);
    try {
      await client.begin(async (sql) => {
        // The table as 0001_baseline.sql made it, with rows an older release wrote.
        await sql.unsafe(`ALTER TABLE instance_models DROP CONSTRAINT ${INSTANCE_MODEL_ROUTE_CONSTRAINT}`);
        await sql.unsafe(`DROP INDEX ${INSTANCE_MODEL_UNNAMED_INDEX}`);
        await sql`CREATE UNIQUE INDEX idx_instance_model_provider ON instance_models USING btree (instance_id, model_id, provider_id)`;
        await sql`INSERT INTO users (id, email, name, password_hash, role) VALUES (${`${prefix}-user`}, ${`${prefix}@example.test`}, 'Amendment', 'not-used', 'user')`;
        await sql`INSERT INTO providers (id, name, type, base_url) VALUES (${`${prefix}-endpoint`}, 'Amendment Endpoint', 'openai-compatible', 'https://endpoint.example.test/v1')`;
        await sql`INSERT INTO provider_accounts (id, user_id, provider_id, nickname) VALUES
          (${`${prefix}-home`}, ${`${prefix}-user`}, ${`${prefix}-endpoint`}, 'Home GPU'),
          (${`${prefix}-work`}, ${`${prefix}-user`}, ${`${prefix}-endpoint`}, 'Work server')`;
        await sql`INSERT INTO instances (id, user_id, name) VALUES (${`${prefix}-instance`}, ${`${prefix}-user`}, 'Notes')`;
        await sql`INSERT INTO instance_models (id, instance_id, model_id, provider_id, provider_account_id) VALUES
          (${`${prefix}-a`}, ${`${prefix}-instance`}, 'qwen3-coder', ${`${prefix}-endpoint`}, ${`${prefix}-home`}),
          (${`${prefix}-b`}, ${`${prefix}-instance`}, 'llama-4', ${`${prefix}-endpoint`}, null)`;
        expect((await pendingSchemaAmendments(sql)).map((amendment) => amendment.name)).toEqual(["instance_models_route_unique"]);

        for (const amendment of await pendingSchemaAmendments(sql)) await amendment.apply(sql);
        expect(await pendingSchemaAmendments(sql)).toEqual([]);
        const rows = await sql<{ id: string }[]>`SELECT id FROM instance_models WHERE instance_id = ${`${prefix}-instance`} ORDER BY id`;
        expect(rows.map((row) => row.id)).toEqual([`${prefix}-a`, `${prefix}-b`]);

        const refused = (insert: (inner: typeof sql) => Promise<unknown>, what: string) => sql.savepoint(insert)
          .then(() => { throw new Error(`${what} was stored`); }, (error: { code?: string }) => expect(error.code).toBe("23505"));
        // The same model from the second account is a row of its own once it has a name of its own; without one (as
        // a release before this one stores it, after a rollback) it is refused as the old index refused it.
        await refused((inner) => inner`INSERT INTO instance_models (id, instance_id, model_id, provider_id, provider_account_id)
          VALUES (${`${prefix}-c`}, ${`${prefix}-instance`}, 'qwen3-coder', ${`${prefix}-endpoint`}, ${`${prefix}-work`})`, "an unnamed second copy");
        await sql`INSERT INTO instance_models (id, instance_id, model_id, provider_id, provider_account_id, alias)
          VALUES (${`${prefix}-c`}, ${`${prefix}-instance`}, 'qwen3-coder', ${`${prefix}-endpoint`}, ${`${prefix}-work`}, 'Qwen3 Coder (Work server)')`;
        // One copy switched on from the provider's list may go unnamed beside the one added by hand; a second may not.
        await sql`INSERT INTO instance_models (id, instance_id, model_id, provider_id, provider_account_id, source)
          VALUES (${`${prefix}-d`}, ${`${prefix}-instance`}, 'llama-4', ${`${prefix}-endpoint`}, ${`${prefix}-work`}, 'provider')`;
        await refused((inner) => inner`INSERT INTO instance_models (id, instance_id, model_id, provider_id, provider_account_id, source)
          VALUES (${`${prefix}-e`}, ${`${prefix}-instance`}, 'llama-4', ${`${prefix}-endpoint`}, ${`${prefix}-home`}, 'provider')`, "a second unnamed provider copy");
        // The same account, or no account, twice is refused even with a name.
        for (const account of [`${prefix}-home`, null]) {
          const model = account ? "qwen3-coder" : "llama-4";
          await refused((inner) => inner`INSERT INTO instance_models (id, instance_id, model_id, provider_id, provider_account_id, alias)
            VALUES (${`${prefix}-dup`}, ${`${prefix}-instance`}, ${model}, ${`${prefix}-endpoint`}, ${account}, 'Named twice')`, `second ${model}`);
        }
        throw rolledBack;
      }).catch((error) => { if (error !== rolledBack) throw error; });
      expect(await pendingSchemaAmendments(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });
  test("a schema 1 database from an older release gets the app provider tables, and its older reader ignores them", async () => {
    assertCatalogPostgresTestDatabase();
    const client = createPostgresClient(process.env.DATABASE_URL!, 1);
    try {
      await client.begin(async (sql) => {
        await sql.unsafe("DROP TABLE managed_app_provider_people; DROP TABLE managed_app_providers");
        expect((await pendingSchemaAmendments(sql)).map((amendment) => amendment.name)).toEqual(["managed_app_providers", "model_group_jobs"]);
        for (const amendment of await pendingSchemaAmendments(sql)) await amendment.apply(sql);
        expect(await pendingSchemaAmendments(sql)).toEqual([]);
        await sql`INSERT INTO users (id, kind, name, role) VALUES (${`${prefix}-service`}, 'service', 'YouEye', 'admin')`;
        await sql`INSERT INTO users (id, kind, name, role, external_issuer, external_subject)
          VALUES (${`${prefix}-person`}, 'external', 'Person', 'user', 'https://id.example.test', ${`${prefix}-sub`})`;
        await sql`INSERT INTO platform_integrations (id, kind, external_server_id, owner_user_id, expected_issuer, expected_audience, expected_subject)
          VALUES (${`${prefix}-integration`}, 'youeye', ${`${prefix}-box`}, ${`${prefix}-service`}, 'https://id.example.test', 'pointer-management', 'youeye-control')`;
        await sql`INSERT INTO managed_app_providers (id, integration_id, external_id, engine_name, name, config, config_hash, state)
          VALUES (${`${prefix}-app`}, ${`${prefix}-integration`}, 'market:ollama', 'app-ollama', 'Ollama', '{}', 'h', 'running')`;
        await sql`INSERT INTO managed_app_provider_people (provider_id, user_id) VALUES (${`${prefix}-app`}, ${`${prefix}-person`})`;
        const refused = (insert: (inner: typeof sql) => Promise<unknown>, code: string) => sql.savepoint(insert)
          .then(() => { throw new Error("stored"); }, (error: { code?: string }) => expect(error.code).toBe(code));
        await refused((inner) => inner`UPDATE managed_app_providers SET state = 'paused'`, "23514");
        await refused((inner) => inner`UPDATE managed_app_provider_people SET pick = 'maybe'`, "23514");
        await refused((inner) => inner`INSERT INTO managed_app_providers (id, integration_id, external_id, engine_name, name, config, config_hash, state)
          VALUES (${`${prefix}-again`}, ${`${prefix}-integration`}, 'market:other', 'app-ollama', 'Other', '{}', 'h', 'running')`, "23505");
        // A person's removal takes their rows with it.
        await sql`DELETE FROM users WHERE id = ${`${prefix}-person`}`;
        expect(await sql`SELECT 1 FROM managed_app_provider_people WHERE provider_id = ${`${prefix}-app`}`).toHaveLength(0);
        throw rolledBack;
      }).catch((error) => { if (error !== rolledBack) throw error; });
      expect(await pendingSchemaAmendments(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test("a schema 1 database from an older release gets one list per job, and keeps every group entry", async () => {
    assertCatalogPostgresTestDatabase();
    const client = createPostgresClient(process.env.DATABASE_URL!, 1);
    try {
      await client.begin(async (sql) => {
        await sql.unsafe(`DROP TABLE embedding_uses;
          ALTER TABLE model_group_entries DROP COLUMN kinds, DROP COLUMN voice;
          ALTER TABLE managed_app_provider_people DROP COLUMN filled`);
        expect((await pendingSchemaAmendments(sql)).map((amendment) => amendment.name)).toEqual(["model_group_jobs"]);
        await sql`INSERT INTO users (id, email, name, password_hash, role) VALUES (${`${prefix}-user`}, ${`${prefix}@example.test`}, 'Amendment', 'not-used', 'user')`;
        await sql`INSERT INTO providers (id, name, type, base_url) VALUES (${`${prefix}-endpoint`}, 'Amendment Endpoint', 'openai-compatible', 'https://endpoint.example.test/v1')`;
        await sql`INSERT INTO model_groups (id, user_id, name) VALUES (${`${prefix}-group`}, ${`${prefix}-user`}, 'Everyday')`;
        const entry = (id: string, model: string, position: number) => sql`INSERT INTO model_group_entries (id, group_id, position, provider_id, model_id)
          VALUES (${id}, ${`${prefix}-group`}, ${position}, ${`${prefix}-endpoint`}, ${model})`;
        await entry(`${prefix}-chat`, "qwen3", 0);
        await entry(`${prefix}-vectors`, "nomic-embed-text", 1);

        for (const amendment of await pendingSchemaAmendments(sql)) await amendment.apply(sql);
        expect(await pendingSchemaAmendments(sql)).toEqual([]);
        const rows = await sql<{ id: string; kinds: unknown; voice: unknown }[]>`SELECT id, kinds, voice FROM model_group_entries
          WHERE group_id = ${`${prefix}-group`} ORDER BY position`;
        expect(rows.map((row) => ({ ...row }))).toEqual([
          { id: `${prefix}-chat`, kinds: null, voice: null }, { id: `${prefix}-vectors`, kinds: null, voice: null },
        ]);
        // The older release, which names only its own columns, still writes rows.
        await entry(`${prefix}-later`, "llama-4", 2);
        throw rolledBack;
      }).catch((error) => { if (error !== rolledBack) throw error; });
      expect(await pendingSchemaAmendments(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test("a schema 1 database from an older release gets the table of video jobs, which goes with its app", async () => {
    assertCatalogPostgresTestDatabase();
    const client = createPostgresClient(process.env.DATABASE_URL!, 1);
    try {
      await client.begin(async (sql) => {
        await sql.unsafe("DROP TABLE video_jobs");
        expect((await pendingSchemaAmendments(sql)).map((amendment) => amendment.name)).toEqual(["video_jobs"]);
        for (const amendment of await pendingSchemaAmendments(sql)) await amendment.apply(sql);
        expect(await pendingSchemaAmendments(sql)).toEqual([]);
        await sql`INSERT INTO users (id, email, name, password_hash, role) VALUES (${`${prefix}-user`}, ${`${prefix}@example.test`}, 'Amendment', 'not-used', 'user')`;
        await sql`INSERT INTO instances (id, user_id, name) VALUES (${`${prefix}-instance`}, ${`${prefix}-user`}, 'Notes')`;
        await sql`INSERT INTO video_jobs (id, user_id, instance_id, connection, model, style, state)
          VALUES (${`${prefix}-job`}, ${`${prefix}-user`}, ${`${prefix}-instance`}, 'studio', 'film', 'openai', 'waiting')`;
        await sql.savepoint((inner) => inner`UPDATE video_jobs SET state = 'lost'`)
          .then(() => { throw new Error("stored"); }, (error: { code?: string }) => expect(error.code).toBe("23514"));
        await sql`DELETE FROM instances WHERE id = ${`${prefix}-instance`}`;
        expect(await sql`SELECT 1 FROM video_jobs WHERE id = ${`${prefix}-job`}`).toHaveLength(0);
        throw rolledBack;
      }).catch((error) => { if (error !== rolledBack) throw error; });
      expect(await pendingSchemaAmendments(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });

  test("a schema 1 database from an older release takes the type and amount of a request, and still its rows", async () => {
    assertCatalogPostgresTestDatabase();
    const client = createPostgresClient(process.env.DATABASE_URL!, 1);
    try {
      await client.begin(async (sql) => {
        await sql.unsafe("ALTER TABLE usage_logs DROP COLUMN kind, DROP COLUMN unit, DROP COLUMN quantity");
        await sql`INSERT INTO users (id, email, name, password_hash, role) VALUES (${`${prefix}-user`}, ${`${prefix}@example.test`}, 'Amendment', 'not-used', 'user')`;
        const older = (id: string) => sql`INSERT INTO usage_logs (id, user_id, model_id, provider_id, input_tokens) VALUES (${id}, ${`${prefix}-user`}, 'qwen3', 'studio', 5)`;
        await older(`${prefix}-before`);
        // Half of it, as a start that was cut off could leave it.
        await sql.unsafe("ALTER TABLE usage_logs ADD COLUMN kind text");
        expect((await pendingSchemaAmendments(sql)).map((amendment) => amendment.name)).toEqual(["usage_logs_kind"]);
        for (const amendment of await pendingSchemaAmendments(sql)) await amendment.apply(sql);
        expect(await pendingSchemaAmendments(sql)).toEqual([]);
        await older(`${prefix}-after`);
        const rows = await sql`SELECT kind, unit, quantity, input_tokens FROM usage_logs WHERE user_id = ${`${prefix}-user`}`;
        expect(rows.map((row) => ({ ...row }))).toEqual(Array(2).fill({ kind: null, unit: null, quantity: null, input_tokens: 5 }));
        throw rolledBack;
      }).catch((error) => { if (error !== rolledBack) throw error; });
      expect(await pendingSchemaAmendments(client)).toEqual([]);
    } finally {
      await client.end();
    }
  });
});
