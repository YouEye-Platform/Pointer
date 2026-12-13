import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { EngineProcess } from "../src/process";
import { alignMediaDefault, engineProviders, releaseDefault, removeUnofferedConnections } from "../../../apps/server/src/services/engine-connections";

// Each test starts the pinned engine (1.5-2 s idle, more under load) and restarts it once.
setDefaultTimeout(60_000);

const roots: string[] = [];
const engines: EngineProcess[] = [];
const servers: ReturnType<typeof Bun.serve>[] = [];
afterEach(async () => {
  for (const engine of engines.splice(0)) await engine.stop();
  for (const server of servers.splice(0)) await server.stop(true);
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

function upstream() {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => Response.json({ object: "list", data: [{ id: "fixture-model", object: "model" }] }) });
  servers.push(server);
  return `http://127.0.0.1:${server.port}/v1`;
}

/** An engine home as an older release left it: offered and unoffered connections, sign-ins included. */
async function seededHome(extra: Record<string, object> = {}) {
  const root = await mkdtemp(join(tmpdir(), "pointer-offered-test-"));
  roots.push(root);
  const homes = Object.fromEntries(["home", "opencodex", "codex", "claude", "config", "cache", "data", "tmp"].map(name => [name, join(root, name)]));
  for (const directory of Object.values(homes)) await mkdir(directory, { mode: 0o700 });
  const base = upstream();
  const config = {
    defaultProvider: "openai",
    providers: {
      "openai-apikey": { adapter: "openai-responses", baseUrl: base, apiKey: "fixture-openai-key", authMode: "key", allowPrivateNetwork: true },
      ollama: { adapter: "openai-chat", baseUrl: base, allowPrivateNetwork: true },
      "custom-lab": { adapter: "openai-chat", baseUrl: base, apiKey: "fixture-lab-key", allowPrivateNetwork: true },
      zai: { adapter: "openai-chat", baseUrl: "https://api.z.ai/api/coding/paas/v4", apiKey: "fixture-coding-plan-key", authMode: "key" },
      ...extra,
    },
    codexAccounts: [{ id: "fixture-chatgpt", email: "", chatgptAccountId: "fixture-chatgpt-account", isMain: false }],
    activeCodexAccountId: "fixture-chatgpt",
    port: 0, hostname: "127.0.0.1",
    clientIntegrations: { codex: false, grok: false, "claude-desktop": false },
    catalogAutoRefresh: { enabled: false }, appOwnedMemoryBudgetMb: 64,
  };
  await writeFile(join(homes.opencodex!, "config.json"), JSON.stringify(config), { mode: 0o600 });
  const seeded = spawnSync(process.execPath, [fileURLToPath(new URL("./fixtures/seed-stored-sign-ins.ts", import.meta.url))], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: homes.home, OPENCODEX_HOME: homes.opencodex, CODEX_HOME: homes.codex, CLAUDE_CONFIG_DIR: homes.claude,
      XDG_CONFIG_HOME: homes.config, XDG_CACHE_HOME: homes.cache, XDG_DATA_HOME: homes.data, TMPDIR: homes.tmp,
      OCX_DISABLE_UPDATE_CHECK: "1", OCX_TELEMETRY: "0", DO_NOT_TRACK: "1" },
  });
  if (seeded.status !== 0) throw new Error(`Seeding failed: ${seeded.stderr}`);
  return { root, initial: { providers: {}, defaultProvider: "openai" } };
}

/** Engine management with every non-GET call counted. */
function counted(engine: EngineProcess) {
  const calls: string[] = [];
  const management = engine.management.bind(engine);
  engine.management = (path: string, init: RequestInit = {}) => {
    if ((init.method ?? "GET") !== "GET") calls.push(`${init.method} ${path}`);
    return management(path, init);
  };
  return calls;
}
const json = async (engine: EngineProcess, path: string) => await (await engine.management(path)).json() as any;

test("an engine start deletes stored sign-ins and keys of providers Pointer no longer offers, and only those", async () => {
  // Qwen Cloud is offered, but not at its token plan's address.
  const { root, initial } = await seededHome({ "qwen-cloud": { adapter: "openai-chat",
    baseUrl: "https://token-plan.maas.qwencloudapi.com/compatible-mode/v1", apiKey: "fixture-coding-plan-qwen", authMode: "key" } });
  const first = await EngineProcess.start(root, initial);
  engines.push(first);
  expect((await json(first, "/api/oauth/accounts?provider=anthropic")).accounts.length).toBe(1);
  expect((await json(first, "/api/providers")).map((row: any) => row.name)).toContain("qwen-cloud");
  expect((await json(first, "/api/codex-auth/accounts")).accounts.some((row: any) => row.id === "fixture-chatgpt")).toBe(true);
  expect((await json(first, "/api/providers")).map((row: any) => row.name)).toContain("zai");

  const logged: string[] = [];
  const log = console.log;
  console.log = (...values: unknown[]) => { logged.push(values.join(" ")); };
  let calls: string[];
  try {
    calls = counted(first);
    expect(await removeUnofferedConnections(first)).toBeGreaterThanOrEqual(3);
  } finally { console.log = log; }
  expect(calls.every(call => call.startsWith("DELETE "))).toBe(true);
  // One line per removal, naming the provider and a count, never a token or an account.
  expect(logged.length).toBeGreaterThanOrEqual(3);
  for (const line of logged) {
    expect(line).toMatch(/^\[pointer\] Removed \d+ /);
    expect(line).not.toMatch(/fixture-(sign-in|chatgpt|coding-plan|openai|lab)/);
  }

  expect((await json(first, "/api/oauth/accounts?provider=anthropic")).accounts).toEqual([]);
  // Only the engine's own placeholder row (no credential) is left.
  expect((await json(first, "/api/codex-auth/accounts")).accounts.filter((row: any) => row.hasCredential !== false)).toEqual([]);
  const names = (await json(first, "/api/providers")).map((row: any) => row.name);
  expect(names).not.toContain("zai");
  expect(names).not.toContain("qwen-cloud");
  // What Pointer offers stays: the OpenAI API key, a model server on the network, a Custom endpoint.
  expect(names).toEqual(expect.arrayContaining(["openai-apikey", "ollama", "custom-lab"]));
  expect((await json(first, "/api/providers")).find((row: any) => row.name === "openai-apikey").hasApiKey).toBe(true);
  await first.stop();
  engines.splice(engines.indexOf(first), 1);

  // A second start finds nothing to delete and makes no call that changes anything.
  const second = await EngineProcess.start(root, initial);
  engines.push(second);
  const again = counted(second);
  expect(await removeUnofferedConnections(second)).toBe(0);
  expect(again).toEqual([]);
});

test("the OpenAI API key stays the default for media across a restart, and gives the place to another connection, or back to ChatGPT, before it goes", async () => {
  const { root, initial } = await seededHome();
  const first = await EngineProcess.start(root, initial);
  engines.push(first);
  const usable = new Map([["openai-apikey", true]]);
  expect(await alignMediaDefault(first, await engineProviders(first), usable)).toBe(true);
  const state = async (engine: EngineProcess) => {
    const rows = await engineProviders(engine);
    // The engine's saved configuration (management has no read of the default).
    const config = JSON.parse(await readFile(join(root, "opencodex", "config.json"), "utf8"));
    return { openai: rows.find(row => row.name === "openai")?.disabled === true, config };
  };
  let now = await state(first);
  expect(now.openai).toBe(true);
  expect(now.config.defaultProvider).toBe("openai-apikey");
  await first.stop();
  engines.splice(engines.indexOf(first), 1);

  // The engine keeps both across a restart, so a start makes no change.
  const second = await EngineProcess.start(root, initial);
  engines.push(second);
  now = await state(second);
  expect(now.openai).toBe(true);
  expect(now.config.defaultProvider).toBe("openai-apikey");
  const calls = counted(second);
  expect(await alignMediaDefault(second, await engineProviders(second), usable)).toBe(false);
  expect(calls).toEqual([]);

  // Pausing the key: another enabled connection takes the default; ChatGPT stays off.
  const patch = (name: string, body: object) => second.management(`/api/providers?name=${name}`, {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  await releaseDefault(second, "openai-apikey");
  expect((await patch("openai-apikey", { disabled: true })).ok).toBe(true);
  now = await state(second);
  expect(now.openai).toBe(true);
  expect(now.config.defaultProvider).not.toBe("openai-apikey");
  expect(now.config.providers[now.config.defaultProvider].disabled).not.toBe(true);

  // Any connection may now be the default: each one removed hands it on, and pausing the last enabled one brings
  // ChatGPT's row back as the default (the engine refuses to turn off its default otherwise).
  for (const name of ["ollama", "custom-lab"]) {
    await releaseDefault(second, name);
    expect((await second.management(`/api/providers?name=${name}`, { method: "DELETE" })).ok).toBe(true);
  }
  // The engine refuses to delete a provider a group still routes to: the default then goes back where it was, and
  // ChatGPT's row off again.
  const combo = await second.management("/api/combos", { method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "group-fixture", combo: { strategy: "failover", targets: [{ provider: "zai", model: "glm-4.6" }] } }) });
  expect(combo.status).toBe(200);
  expect(await second.defaultProvider()).toBe("zai");
  const giveBack = await releaseDefault(second, "zai");
  expect(await second.defaultProvider()).toBe("openai");
  const refused = await second.management("/api/providers?name=zai", { method: "DELETE" });
  expect(refused.status).toBe(409);
  await giveBack!();
  expect(await second.defaultProvider()).toBe("zai");
  expect((await state(second)).openai).toBe(true);
  expect((await second.management("/api/combos?id=group-fixture", { method: "DELETE" })).ok).toBe(true);

  await releaseDefault(second, "zai");
  expect((await patch("zai", { disabled: true })).ok).toBe(true);
  now = await state(second);
  expect(now.openai).toBe(false);
  expect(now.config.defaultProvider).toBe("openai");
  // The paused key and the paused provider go without a fuss.
  for (const name of ["openai-apikey", "zai"])
    expect((await second.management(`/api/providers?name=${name}`, { method: "DELETE" })).ok).toBe(true);
});
