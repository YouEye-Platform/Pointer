# Development and validation

## Toolchain

Use the versions pinned at the repository root:

- Node.js 26.15.1;
- pnpm 12.31.0;
- TypeScript 5.9.3;
- Bun 1.5.0;
- PostgreSQL 17 for integration tests.

Run `pnpm install --frozen-lockfile` after the lockfile is committed. Provider
credentials and production environment values must never be copied into the
repository or test logs.

## Local environment

Create `apps/server/.env` from the example and use a dedicated development
database. The server requires database, JWT, encryption and CORS configuration.
Never point destructive or integration tests at production.

For same-origin browser development:

```bash
pnpm dev:server
API_PROXY_TARGET=http://127.0.0.1:4000 pnpm dev:web
```

`NEXT_PUBLIC_API_URL` is optional. Leave it empty for the deployed same-origin
topology. Set it only when deliberately developing the web client against a
different server origin.

## Gates

Fast local gate:

```bash
pnpm verify
```

It includes `pnpm lint`: ESLint over the web app with Next's rules
(`apps/web/eslint.config.mjs`), no warnings allowed. A rule is turned off only
in that file, with the reason beside it.

Complete gate:

```bash
pnpm test:postgres
pnpm test:e2e
pnpm artifact:server
pnpm artifact:web
pnpm artifact:verify
```

PostgreSQL tests are guarded and run only through `test:postgres`; the ordinary
unit suite reports them as skipped. With no `DATABASE_URL`,
`test:postgres` creates a uniquely named local test database, initializes it
through the release migration runner, runs the suites and drops only that
temporary database. With `DATABASE_URL` supplied (as in CI), it requires a
database name containing a distinct `test` segment, applies pending migrations
and sets the catalog and managed safety expectations to that exact name unless
they were supplied explicitly. Safety checks reject every non-test name.
Playwright builds and starts the production standalone web output before
exercising Chromium.

## Contract changes

Edit the canonical spec under `packages/contracts/specs`, then run:

```bash
pnpm contracts:generate
pnpm contracts:check
pnpm typecheck
```

Commit the spec and generated TypeScript together. Do not hand-edit
`packages/contracts/src/generated/platform-api-v1.ts`.

## Release artifacts

`VERSION` holds the release line (`X.Y.Z`); change it only to start the next
line. Each dev build is named `X.Y.Z-dev.N` by the release tool, which passes the
name as `YOUEYE_VERSION`; the build checks it against `VERSION` and bakes and
writes only the line and the git tree. The standalone artifact scripts write the
line with the source commit suffix. No version is written into `package.json` or
other tracked files.

Schema versions describe database compatibility, not release numbers. When
adding a numbered migration, also update
`apps/server/src/db/latest-schema.mjs`; readiness, migration validation and the
managed manifest consume that shared value. Do not bump it for a release with
no schema change. Published versions retain their original source identity;
release changed source under a new version rather than replacing an artifact.

## Database schema and migrations

`apps/server/drizzle/0001_baseline.sql` creates the complete schema of a fresh
database (schema version 1). `scripts/migrate.ts` applies every migration above
the version recorded in `pointer_schema_versions` and refuses anything else:
gaps, a database newer than the release, or Pointer tables without version
records.

A numbered migration raises the recorded version, and an older release refuses
a newer one: after a rollback to it (installed YouEye boxes roll back the
program, never the database) Pointer would not start. So the schema stays at
version 1 (`latest-schema.test.ts` holds it there), and a change that every
release reading version 1 tolerates (a relaxed or added constraint or index, an
added nullable column it never reads) is a **schema amendment** instead:

1. Add it to `SCHEMA_AMENDMENTS` in `apps/server/src/db/schema-amendments.ts`:
   `applied` reads the catalogue, `apply` is idempotent. The runner applies
   pending amendments on every run, after the numbered migrations, in the same
   transaction; `--check` lists the pending ones.
2. Update `apps/server/src/db/schema.ts` so the Drizzle schema matches.
3. Add a PostgreSQL-backed test that applies it to a version 1 database as an
   older release left it, keeping its rows, and run the previous release's
   PostgreSQL-backed tests against a database it amended.
4. Read what an older release can write into the amended table. After a
   rollback it writes there without the new release's checks, and the next
   update reads those rows: the reader must not fail on them.

The first amendment, `instance_models_route_unique`, lets an instance hold one
model per provider and account (the same model from two custom endpoints).
Its partial index `idx_instance_models_unnamed_route` lets only one copy of a
model from one provider (per source) go without an alias: the instance routes
give a second copy a name of its own, and an older release, which names none, is
refused it as the old index refused it. An older release can still store a copy
the person names like another model. Model resolution (`buildModelIndex`) therefore offers a
direct model whose public name is taken as "<name> (<account or provider
name>)", or leaves it out with a log line, instead of failing the instance; a
clash between group entries still fails closed, since groups check their names.

A change that an older release cannot run with needs its own plan before any
code. Its numbered migration is written by hand:

1. Add `apps/server/drizzle/0002_<name>.sql` (lower-case words joined by `_`),
   written to run once inside the runner's transaction on a database at the
   previous version.
2. Raise `LATEST_POINTER_SCHEMA_VERSION` in
   `apps/server/src/db/latest-schema.mjs` (and its `.d.mts`) to the new number.
3. Update `apps/server/src/db/schema.ts` so the Drizzle schema matches.
4. Migrate a scratch database, run the PostgreSQL-backed tests against it
   (`pnpm test:postgres`) and add assertions for new constraints to
   `apps/server/src/db/baseline.test.ts` or a PostgreSQL-backed test.

Never edit `0001_baseline.sql` after the Release; before the Release it may be
regenerated from a migrated database (`pg_dump --schema-only`).

Artifact scripts refuse a dirty worktree:

```bash
pnpm artifact:server
pnpm artifact:web
pnpm artifact:verify
```

Outputs are written to `.artifacts/` and are intentionally ignored by Git.
The server artifact contains source, CLI, the numbered schema migrations
(starting with the baseline), the guarded migration runner and resolved dependencies so
Bun can load provider handlers dynamically and the exact release can apply its
schema. The web artifact is Next.js 16.5.3 standalone output.

Create a development database with the same runner used for releases
(`db:migrate`):

```bash
createdb pointer_dev
cd apps/server
DATABASE_URL='postgresql:///pointer_dev?host=/var/run/postgresql' \
  bun run db:migrate --expect-database pointer_dev
```

## Codex model discovery

The Codex backend filters model discovery by `client_version`. The provider
handler pins the tested native CLI compatibility version (currently `0.159.2`),
independently of Pointer's package version. `0.0.0` is also filtered and must not
be treated as an unversioned request. Check the connected account's returned
catalog when upgrading; a public model release alone does not establish account
availability. Refresh the account inventory after installing a discovery update.

A successful connection can still return an older, incomplete model list. The
compatibility regression therefore checks discovery of GPT-6.1 Sol alongside
existing models, not just HTTP success. The fallback catalog is not consulted
when the authenticated backend returns a nonempty list.
