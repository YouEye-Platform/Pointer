# Pointer

Pointer uses [OpenCodex](https://opencodex.me/) for model proxying, alongside
Pointer's accounts, model groups, application instances and host integrations.
Pointer-owned code is MIT licensed; see [attribution](NOTICE.md) for upstream
and asset notices. Engine integration acceptance is tracked in
[the engine integration document](docs/opencodex-engine.md).

Pointer is a self-hosted AI gateway and browser control surface. It provides
one product and one repository while retaining a strict runtime boundary:

- `apps/server` owns authentication, provider credentials, model discovery,
  routing, protocol translation, persistence, telemetry and managed-host
  integration.
- `apps/web` is an optional browser client. It stores no provider secrets and
  has no direct database or provider access.
- `packages/contracts` is the shared API and capability boundary.
- `packages/cli` is the headless command-line client.

The full deployment runs server, web and a path router in one LXC behind one
origin. The same server artifact can also be installed without web, and managed
mode retains isolated management and inference listeners for YouEye.

## Providers

Pointer offers only providers whose terms let a product like it offer them: API
keys billed to their owner, plans whose terms allow any tool, model servers on
your network and Custom endpoints. Subscription sign-ins whose terms forbid
other apps (ChatGPT, Claude and the like) are not offered; ChatGPT models are
reached with an OpenAI API key. A provider's models appear once you add it.
Updating deletes sign-ins and keys an engine stored for providers no longer
offered. The list, and how to add a provider to it, is in
[the engine integration document](docs/opencodex-engine.md#which-providers-pointer-offers).

## Quick start

Requirements: Node.js 26.15.0, pnpm 12.29.0, Bun 1.4.5 and PostgreSQL 17.

```bash
pnpm install
cp apps/server/.env.example apps/server/.env
# Fill the local-only values in apps/server/.env, then create the database.
createdb pointer_dev
pnpm --filter @pointer/server db:migrate --expect-database pointer_dev
pnpm dev:server
```

In another shell:

```bash
API_PROXY_TARGET=http://127.0.0.1:4000 pnpm dev:web
```

Open `http://127.0.0.1:3000`. Production does not use the development rewrite:
the Pointer router sends `/api`, `/v1`, `/v1beta`, health and capability paths
to the server and all other paths to web.

## Validation

```bash
pnpm typecheck
pnpm contracts:check
pnpm deployment:check
pnpm build
pnpm test:unit
pnpm test:postgres
pnpm test:e2e
```

`pnpm verify:full` additionally creates and checks immutable server and web
artifacts. Artifact creation requires a clean Git commit so release identity is
never ambiguous.

## Documentation

- [Architecture](docs/architecture.md)
- [Development and validation](docs/development.md)
- [Standalone and headless deployment](docs/deployment.md)
- [Operations and rollback](docs/operations.md)
- [Managed/YouEye integration](docs/managed-youeye.md)
- [Contracts](docs/contracts.md)
- [Imported source provenance](docs/migration/source-baseline.md)
- [Deployment guidance](docs/deployments/README.md)

The deeper server and web references are under `docs/reference`.
