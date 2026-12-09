import { afterEach, describe, expect, test } from "bun:test";
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { readFileSync } from "node:fs";

import { configPath, loadConfig, saveConfig } from "../src/config";
import { displayRelease, releaseLine } from "../src/version";

const originalConfig = process.env.POINTER_CONFIG;
const originalApiUrl = process.env.POINTER_API_URL;
const temporaryPaths: string[] = [];

afterEach(async () => {
  if (originalConfig === undefined) delete process.env.POINTER_CONFIG;
  else process.env.POINTER_CONFIG = originalConfig;
  if (originalApiUrl === undefined) delete process.env.POINTER_API_URL;
  else process.env.POINTER_API_URL = originalApiUrl;

  await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function temporaryConfigPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "pointer-cli-test-"));
  temporaryPaths.push(directory);
  return join(directory, "nested", "config.json");
}

describe("CLI configuration", () => {
  test("persists and reloads credentials at POINTER_CONFIG", async () => {
    const path = await temporaryConfigPath();
    process.env.POINTER_CONFIG = path;

    expect(configPath()).toBe(path);
    await saveConfig({
      apiUrl: "https://pointer.example",
      token: "jwt-token",
      apiKey: "ptr_test",
      userEmail: "owner@example.com",
      instanceId: "instance-1",
    });

    expect(await loadConfig()).toEqual({
      apiUrl: "https://pointer.example",
      token: "jwt-token",
      apiKey: "ptr_test",
      userEmail: "owner@example.com",
      instanceId: "instance-1",
    });
  });

  test("uses POINTER_API_URL when the config is missing or corrupt", async () => {
    const path = await temporaryConfigPath();
    process.env.POINTER_CONFIG = path;
    process.env.POINTER_API_URL = "https://fallback.example";

    expect(await loadConfig()).toEqual({ apiUrl: "https://fallback.example" });
    await Bun.write(path, "not-json");
    expect(await loadConfig()).toEqual({ apiUrl: "https://fallback.example" });
  });
});

describe("CLI entrypoint", () => {
  test("prints help and version without contacting the API", async () => {
    const cwd = join(import.meta.dir, "..");
    const help = Bun.spawn(["bun", "run", "src/index.ts", "--help"], { cwd, stdout: "pipe", stderr: "pipe" });
    expect(await help.exited).toBe(0);
    expect(await new Response(help.stdout).text()).toContain("Usage: pointer <command>");

    const version = Bun.spawn(["bun", "run", "src/index.ts", "--version"], { cwd, stdout: "pipe", stderr: "pipe" });
    expect(await version.exited).toBe(0);
    const line = readFileSync(join(import.meta.dir, "..", "..", "..", "VERSION"), "utf8").trim();
    expect((await new Response(version.stdout).text()).trim()).toBe(displayRelease(line));

    const verbose = Bun.spawn(["bun", "run", "src/index.ts", "version", "--verbose"], { cwd, stdout: "pipe", stderr: "pipe" });
    expect(await verbose.exited).toBe(0);
    expect((await new Response(verbose.stdout).text()).trim()).toBe(line);
  });
});

describe("the shipped CLI", () => {
  test("knows its version from the build, with no VERSION file beside it (the server artifact's cli/pointer.js)", async () => {
    const cwd = join(import.meta.dir, "..");
    const line = readFileSync(join(cwd, "..", "..", "VERSION"), "utf8").trim();
    const dir = await mkdtemp(join(tmpdir(), "pointer-cli-artifact-"));
    try {
      // As the package's build script and scripts/build-server-artifact.mjs: dist/index.js → <stage>/cli/pointer.js.
      const build = Bun.spawn(["bun", "build", "src/index.ts", "--outdir", join(dir, "dist"), "--target", "bun"], { cwd, stdout: "pipe", stderr: "pipe" });
      expect(await build.exited).toBe(0);
      const shipped = join(dir, "opt", "pointer", "current", "server", "cli", "pointer.js");
      await mkdir(dirname(shipped), { recursive: true });
      await copyFile(join(dir, "dist", "index.js"), shipped);
      await rm(join(dir, "dist"), { recursive: true, force: true });

      const version = Bun.spawn(["bun", shipped, "--version"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
      expect(await version.exited).toBe(0);
      expect((await new Response(version.stdout).text()).trim()).toBe(displayRelease(line));
      const verbose = Bun.spawn(["bun", shipped, "version", "--verbose"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
      expect(await verbose.exited).toBe(0);
      expect((await new Response(verbose.stdout).text()).trim()).toBe(line);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("release line", () => {
  test("is the VERSION text when it is a release line, else development", () => {
    expect(releaseLine("0.7.0\n")).toBe("0.7.0");
    expect(releaseLine("0.7")).toBe("development");
    expect(releaseLine("")).toBe("development");
  });
});

describe("version display", () => {
  test("shows YouEye's numbering: 0.7 for 0.7.0, the patch when there is one", () => {
    for (const [version, shown] of [
      ["0.7.0", "0.7"], ["0.7.1", "0.7.1"], ["0.10.0", "0.10"], ["1.0.0", "1.0"],
      ["0.7.0-dev.5", "0.7 Dev 5"], ["0.7.0-alpha.3", "0.7 Alpha 3"], ["0.7.1-beta.1", "0.7.1 Beta 1"],
      ["0.7.0-test-x1.2", "0.7.0-test-x1.2"], ["0.7", "0.7"], ["development", "development"],
    ]) expect(displayRelease(version)).toBe(shown);
  });
});
