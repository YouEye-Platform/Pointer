import { describe, expect, test } from "bun:test";
import { startSteps } from "./managed-start";

describe("managed start", () => {
  test("prepares the state folders, copies the UI, then migrates", () => {
    expect(startSteps("/opt/pointer", {
      POINTER_ENGINE_STATE_DIR: "/var/lib/pointer/engine",
      POINTER_UI_ARCHIVE_DIRS: "/var/lib/pointer/ui,/var/lib/pointer/ui-old",
      POINTER_MIGRATE_ON_START: "pointer",
    })).toEqual([
      { kind: "folder", path: "/var/lib/pointer/engine", mode: 0o700 },
      { kind: "folder", path: "/var/lib/pointer/ui", mode: 0o755 },
      { kind: "copy", from: "/opt/pointer/ui", to: "/var/lib/pointer/ui" },
      { kind: "migrate", database: "pointer" },
    ]);
  });

  test("does nothing it is not asked to", () => {
    expect(startSteps("/opt/pointer", {})).toEqual([]);
  });

  test("refuses a database name that is not one name", () => {
    expect(() => startSteps("/opt/pointer", { POINTER_MIGRATE_ON_START: "pointer; drop" })).toThrow(/one database/);
  });
});
