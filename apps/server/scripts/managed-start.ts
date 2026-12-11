// The start of a managed Pointer in its own container image (YouEye 0.8.0 on): what YouEye ran inside the
// container before the service started is now the container's own start-up, so the image needs no shell.
// From the environment the image's command loads (--env-file):
// - POINTER_ENGINE_STATE_DIR: made (mode 0700) when missing;
// - POINTER_UI_ARCHIVE_DIRS: its first folder is made (0755) and receives the release's ui/ (kept archives of
//   earlier releases stay);
// - POINTER_MIGRATE_ON_START=<database>: migrate.js --expect-database <database> runs first; a failed migration
//   ends the start with its exit code, so the server never runs on a database it does not know.
// Then server.js runs in this process.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export type StartStep =
  | { kind: "folder"; path: string; mode: number }
  | { kind: "copy"; from: string; to: string }
  | { kind: "migrate"; database: string };

const DATABASE = /^[A-Za-z0-9_-]+$/;

/** The steps before the server, in order, for a release folder and an environment. */
export function startSteps(root: string, env: Record<string, string | undefined>): StartStep[] {
  const steps: StartStep[] = [];
  const engine = env.POINTER_ENGINE_STATE_DIR?.trim();
  if (engine) steps.push({ kind: "folder", path: engine, mode: 0o700 });
  const archive = env.POINTER_UI_ARCHIVE_DIRS?.split(",")[0]?.trim();
  if (archive) {
    steps.push({ kind: "folder", path: archive, mode: 0o755 });
    steps.push({ kind: "copy", from: join(root, "ui"), to: archive });
  }
  const database = env.POINTER_MIGRATE_ON_START?.trim();
  if (database) {
    if (!DATABASE.test(database)) throw new Error("POINTER_MIGRATE_ON_START must name one database");
    steps.push({ kind: "migrate", database });
  }
  return steps;
}

function run(root: string, step: StartStep) {
  switch (step.kind) {
    case "folder":
      mkdirSync(step.path, { recursive: true, mode: step.mode });
      return;
    case "copy":
      cpSync(step.from, step.to, { recursive: true, force: true, preserveTimestamps: true });
      return;
    case "migrate": {
      const result = spawnSync(process.execPath, [join(root, "migrate.js"), "--expect-database", step.database], {
        stdio: "inherit",
        env: process.env,
      });
      if (result.status !== 0) {
        console.error(`pointer-start: the database migration failed (exit ${result.status ?? result.signal})`);
        process.exit(result.status || 1);
      }
      return;
    }
  }
}

if (import.meta.main) {
  const root = import.meta.dir;
  for (const step of startSteps(root, process.env)) run(root, step);
  // A path the bundler leaves alone: server.js is the release's own file beside this one.
  const server = join(root, "server.js");
  await import(server);
}
