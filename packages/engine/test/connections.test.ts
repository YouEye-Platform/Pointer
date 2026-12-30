import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EnginePool, LOCAL_BY_DEFINITION, readSavedConnections, savedConnection } from "../src";
import { ownerStateDirectory } from "../src/connections";

const root = mkdtempSync(join(tmpdir(), "pointer-connections-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const save = (owner: string, config: unknown, mode = 0o600) => {
  const directory = join(ownerStateDirectory(root, owner), "opencodex");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  rmSync(join(directory, "config.json"), { force: true });
  writeFileSync(join(directory, "config.json"), typeof config === "string" ? config : JSON.stringify(config), { mode });
};
const base = { baseUrl: "https://api.example.test/v1", adapter: "openai-chat" };

test("an owner's saved connections are read without an engine: every key that is on, the active one first", async () => {
  save("alice", { providers: {
    one: { ...base, apiKey: "b", apiKeyPool: [{ id: "1", key: "a" }, { id: "2", key: "b" }, { id: "3", key: "c", disabled: true }],
      headers: { "x-team": "red", "x-env": "$TEAM", "x-number": 4 }, allowPrivateNetwork: true },
    bare: { ...base, apiKey: "only", disabled: true },
    keyless: { ...base, adapter: "openai-responses", authMode: "local" },
    unusable: { adapter: "openai-chat" },
  } });
  const pool = new EnginePool(root, 1);
  const rows = await pool.connections("alice");
  expect([...rows.keys()]).toEqual(["one", "bare", "keyless"]);
  expect(rows.get("one")).toEqual({ name: "one", baseUrl: base.baseUrl, adapter: "openai-chat", keys: ["b", "a"], paused: false,
    unreadableKey: false, headers: { "x-team": "red" }, allowPrivateNetwork: true, videoApi: false, disabled: false });
  expect(rows.get("bare")).toMatchObject({ keys: ["only"], disabled: true, allowPrivateNetwork: false });
  expect(rows.get("keyless")).toMatchObject({ keys: [], adapter: "openai-responses", authMode: "local", unreadableKey: false });
  await pool.stop();
});

test("a paused key and a key kept elsewhere are never handed out", () => {
  expect(savedConnection("x", { ...base, apiKey: "a", apiKeyPool: [{ key: "a", disabled: true }] })).toMatchObject({ keys: [], paused: true });
  // The engine pauses the connection when the active key is off, and moves to another key by itself.
  expect(savedConnection("x", { ...base, apiKey: "a", apiKeyPool: [{ key: "a", disabled: true }, { key: "b" }] })).toMatchObject({ keys: [], paused: true });
  expect(savedConnection("x", { ...base, apiKeyPool: [{ key: "a", disabled: true }, { key: "b" }] })).toMatchObject({ keys: ["b"], paused: false });
  for (const reference of ["$OPENAI_API_KEY", "${OPENAI_API_KEY}", "keychain:x", "gcp-sa:x"])
    expect(savedConnection("x", { ...base, apiKey: reference })).toMatchObject({ keys: [], paused: false, unreadableKey: true });
});

test("an owner without an engine has no connections; a damaged or open file is refused", async () => {
  expect((await readSavedConnections(root, "nobody")).size).toBe(0);
  save("broken", "{");
  await expect(readSavedConnections(root, "broken")).rejects.toThrow();
  save("open", { providers: {} }, 0o644);
  await expect(readSavedConnections(root, "open")).rejects.toThrow("private regular file");
});

test("the providers that are local by definition match the pinned engine", () => {
  const registry = new URL("../node_modules/@bitkyc08/opencodex/src/providers/registry/", import.meta.url);
  const found = readdirSync(registry).filter(name => name.startsWith("entries-")).flatMap(name => {
    // Each entry starts with its id; the flag belongs to the entry before the next id.
    const parts = readFileSync(new URL(name, registry), "utf8").split(/\bid: "(?=[a-z0-9-]+", )|\bid: "(?=[a-z0-9-]+",?\s)/);
    return parts.slice(1).filter(part => part.includes("allowPrivateNetworkByDefault: true")).map(part => part.slice(0, part.indexOf('"')));
  });
  expect(found.sort()).toEqual([...LOCAL_BY_DEFINITION].sort());
  expect(savedConnection("ollama", { baseUrl: "http://localhost:11434/v1" })?.allowPrivateNetwork).toBe(true);
});
