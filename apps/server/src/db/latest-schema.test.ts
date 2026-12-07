import { expect, test } from "bun:test";
import { readdir } from "node:fs/promises";
import { LATEST_POINTER_SCHEMA_VERSION } from "./latest-schema.mjs";

test("latest schema authority matches the packaged migration set", async () => {
  const migrations = await readdir(new URL("../../drizzle/", import.meta.url));
  const versions = migrations
    .map((name) => /^(\d{4})_[a-z0-9_]+\.sql$/.exec(name)?.[1])
    .filter((version): version is string => version !== undefined)
    .map(Number);

  expect(Math.max(...versions)).toBe(LATEST_POINTER_SCHEMA_VERSION);
});

// A second migration would leave a rolled-back Pointer refusing the database:
// readiness accepts only schema 1, and an update restores the program, not the
// database. Changing that needs a compatible plan first (derived data such as a
// model's kind lives in raw_metadata instead).
test("the schema stays at the single baseline migration", async () => {
  const entries = (await readdir(new URL("../../drizzle/", import.meta.url))).sort();
  expect(entries).toEqual(["0001_baseline.sql"]);
  expect(LATEST_POINTER_SCHEMA_VERSION).toBe(1);
});
