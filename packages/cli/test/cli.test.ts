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

describe("provider files", () => {
  /** A stand-in server: the routes the provider commands use, recording what they were sent. */
  function fakeServer(existing: string[], refuse: string[] = []) {
    const calls: Array<{ method: string; path: string; body?: any }> = [];
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        const body = request.method === "GET" ? undefined : await request.json();
        calls.push({ method: request.method, path: url.pathname, body });
        if (request.headers.get("authorization") !== "Bearer jwt-token") return Response.json({ error: "no" }, { status: 401 });
        if (url.pathname === "/api/connections/providers" && request.method === "GET")
          return Response.json(existing.map(name => ({ name, adapter: "openai-chat", baseUrl: "http://x/v1", hasApiKey: false })));
        if (url.pathname === "/api/connections/providers" && refuse.includes(body?.name))
          return Response.json({ error: "The engine refused this address" }, { status: 400 });
        if (url.pathname === "/api/connections/providers") return Response.json({ ok: true });
        if (url.pathname === "/api/connections/sync") return Response.json({ ok: true });
        if (url.pathname === "/api/connections/provider-file")
          return Response.json({ file: `schema: youeye.ai-provider.v1\nproviders:\n  - id: home${body.withKey ? "\n    key: sk-fixture" : ""}\n`, filename: "home.yaml" });
        return Response.json({ error: "not found" }, { status: 404 });
      },
    });
    return { calls, server };
  }

  async function run(args: string[], apiUrl: string) {
    const path = await temporaryConfigPath();
    await mkdir(dirname(path), { recursive: true });
    await Bun.write(path, JSON.stringify({ apiUrl, token: "jwt-token" }));
    const child = Bun.spawn(["bun", "run", "src/index.ts", ...args], {
      cwd: join(import.meta.dir, ".."), stdout: "pipe", stderr: "pipe",
      env: { ...process.env, POINTER_CONFIG: path },
    });
    return { code: await child.exited, out: await new Response(child.stdout).text(), err: await new Response(child.stderr).text() };
  }

  async function file(text: string) {
    const directory = await mkdtemp(join(tmpdir(), "pointer-cli-file-"));
    temporaryPaths.push(directory);
    await Bun.write(join(directory, "providers.yaml"), text);
    return join(directory, "providers.yaml");
  }

  const twoEntries = `schema: youeye.ai-provider.v1
providers:
  - id: litellm
    base_url: http://litellm:4000/v1
    key: sk-fixture
  - id: ollama
    base_url: http://ollama:11434/v1
    models: [llama3]
`;

  test("add --file posts each entry as custom-<id>, skips a name that exists unless --replace, then syncs", async () => {
    const { calls, server } = fakeServer(["custom-ollama"]);
    try {
      const path = await file(twoEntries);
      const first = await run(["provider", "add", "--file", path], server.url.origin);
      expect(first.code).toBe(0);
      const posted = calls.filter(call => call.method === "POST" && call.path === "/api/connections/providers");
      expect(posted.map(call => call.body.name)).toEqual(["custom-litellm"]);
      expect(posted[0]!.body.provider).toMatchObject({ adapter: "openai-chat", baseUrl: "http://litellm:4000/v1", apiKey: "sk-fixture" });
      expect(first.out).toContain("skipped custom-ollama");
      expect(calls.some(call => call.path === "/api/connections/sync")).toBe(true);

      calls.length = 0;
      const again = await run(["provider", "add", "--file", path, "--replace"], server.url.origin);
      expect(again.code).toBe(0);
      expect(calls.filter(call => call.method === "POST" && call.path === "/api/connections/providers").map(call => call.body.name))
        .toEqual(["custom-litellm", "custom-ollama"]);
      // The file has no key for the one it replaces: the server is asked to keep the saved one; a new one is sent as it is.
      const replacedBodies = calls.filter(call => call.method === "POST" && call.path === "/api/connections/providers").map(call => call.body);
      expect(replacedBodies[1]).toMatchObject({ name: "custom-ollama", keepKey: true });
      expect(replacedBodies[0]).not.toHaveProperty("keepKey");
      expect(again.out).toContain("replaced custom-ollama");
    } finally { server.stop(true); }
  });

  test("--replace=true replaces too, and an entry the server refuses does not stop the others", async () => {
    const { calls, server } = fakeServer(["custom-ollama"], ["custom-litellm"]);
    try {
      const path = await file(twoEntries);
      const result = await run(["provider", "add", "--replace=true", "--file", path], server.url.origin);
      expect(result.code).toBe(1);
      expect(calls.filter(call => call.method === "POST" && call.path === "/api/connections/providers").map(call => call.body.name))
        .toEqual(["custom-litellm", "custom-ollama"]);
      expect(result.err).toContain("failed custom-litellm: The engine refused this address");
      expect(result.out).toContain("replaced custom-ollama");
      expect(calls.some(call => call.path === "/api/connections/sync")).toBe(true);
    } finally { server.stop(true); }
  });

  test("a refused file names each problem's field and adds nothing", async () => {
    const { calls, server } = fakeServer([]);
    try {
      const path = await file("schema: youeye.ai-provider.v1\nproviders:\n  - base_url: https://a.example.com/v1\n    defualt_model: x\n");
      const result = await run(["provider", "add", "--file", path], server.url.origin);
      expect(result.code).toBe(1);
      expect(result.err).toContain("providers[0].defualt_model");
      expect(calls).toHaveLength(0);
    } finally { server.stop(true); }
  });

  test("export asks for the key only with --with-key", async () => {
    const { calls, server } = fakeServer([]);
    try {
      const without = await run(["provider", "export", "home"], server.url.origin);
      expect(without.code).toBe(0);
      expect(without.out).not.toContain("key:");
      const withKey = await run(["provider", "export", "home", "--with-key"], server.url.origin);
      expect(withKey.out).toContain("key: sk-fixture");
      const before = await run(["provider", "export", "--with-key", "home"], server.url.origin);
      expect(before.code).toBe(0);
      const spelled = await run(["provider", "export", "home", "--with-key=true"], server.url.origin);
      expect(spelled.out).toContain("key: sk-fixture");
      expect(calls.filter(call => call.path === "/api/connections/provider-file").map(call => call.body))
        .toEqual([{ name: "home", withKey: false }, { name: "home", withKey: true }, { name: "home", withKey: true }, { name: "home", withKey: true }]);
    } finally { server.stop(true); }
  });
});
