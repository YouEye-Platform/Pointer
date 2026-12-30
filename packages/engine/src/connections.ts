import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * One of an owner's connections as their engine keeps it, for the requests Pointer sends to a provider itself
 * (embeddings, speech, images and the like). It is read from the engine's saved configuration, so no engine has to run
 * and none of the few engine places is taken.
 */
export type SavedConnection = {
  name: string;
  baseUrl: string;
  adapter: string;
  authMode?: string;
  /** The keys that are on, the active one first. A reference to a key kept elsewhere is not a key. */
  keys: string[];
  /** Whether the connection has a key that is switched off, and none that may be used in its place. */
  paused: boolean;
  /** Whether the connection names a key this process cannot read (an environment or key store reference). */
  unreadableKey: boolean;
  headers: Record<string, string>;
  allowPrivateNetwork: boolean;
  /** The engine itself makes videos over this connection, when it has a key. */
  videoApi: boolean;
  disabled: boolean;
};

/**
 * The engine's presets for model servers on the owner's own network, which it lets reach private addresses without the
 * connection saying so (connections.test.ts checks the list against the engine's registry).
 */
export const LOCAL_BY_DEFINITION = ["ollama", "vllm", "lm-studio", "omlx", "rapid-mlx", "litellm"] as const;

/** `$NAME` and `${NAME}` name an environment variable, `keychain:` and `gcp-sa:` an entry of the key store. */
const isReference = (value: string) => value.startsWith("$") || value.startsWith("keychain:") || value.startsWith("gcp-sa:");
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** Where the engine of `owner` keeps its state, below the pool's root. */
export const ownerStateDirectory = (root: string, owner: string) => join(root, createHash("sha256").update(owner).digest("hex"));

/** A provider row of the engine's configuration as a connection, or undefined when it has no usable address. */
export function savedConnection(name: string, row: unknown): SavedConnection | undefined {
  if (!record(row) || typeof row.baseUrl !== "string" || !row.baseUrl.trim()) return undefined;
  const pool = (Array.isArray(row.apiKeyPool) ? row.apiKeyPool : []).flatMap(entry =>
    record(entry) && typeof entry.key === "string" && entry.key.trim() ? [{ key: entry.key, off: entry.disabled === true }] : []);
  const active = typeof row.apiKey === "string" && row.apiKey.trim() ? row.apiKey : undefined;
  // As the engine decides it: a switched-off active key pauses the connection; it moves to another key by itself.
  const paused = pool.length > 0 && (pool.every(entry => entry.off)
    || (active !== undefined && pool.some(entry => entry.off && entry.key === active) && !pool.some(entry => !entry.off && entry.key === active)));
  const stated = paused ? [] : [...new Set([...(active ? [active] : []), ...pool.filter(entry => !entry.off).map(entry => entry.key)])];
  const keys = stated.filter(key => !isReference(key));
  const headers = record(row.headers)
    ? Object.fromEntries(Object.entries(row.headers).filter((pair): pair is [string, string] => typeof pair[1] === "string" && !pair[1].startsWith("$")))
    : {};
  return {
    name, baseUrl: row.baseUrl.trim(), adapter: typeof row.adapter === "string" ? row.adapter : "openai-chat",
    ...(typeof row.authMode === "string" ? { authMode: row.authMode } : {}),
    keys, paused, unreadableKey: stated.length > 0 && keys.length === 0, headers,
    allowPrivateNetwork: row.allowPrivateNetwork === true || (LOCAL_BY_DEFINITION as readonly string[]).includes(name),
    videoApi: row.videoApi === "openai", disabled: row.disabled === true,
  };
}

/** The connections saved for `owner`; none when their engine never ran. */
export async function readSavedConnections(root: string, owner: string): Promise<Map<string, SavedConnection>> {
  const path = join(ownerStateDirectory(root, owner), "opencodex", "config.json");
  for (let attempt = 0; ; attempt++) {
    try {
      const file = await lstat(path);
      if (!file.isFile() || (file.mode & 0o077) !== 0) throw new Error("Engine configuration must be a private regular file");
      const saved = JSON.parse(await readFile(path, "utf8")) as { providers?: unknown };
      const connections = new Map<string, SavedConnection>();
      for (const [name, row] of Object.entries(record(saved.providers) ? saved.providers : {})) {
        const connection = savedConnection(name, row);
        if (connection) connections.set(name, connection);
      }
      return connections;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Map();
      // The engine may be saving at this moment: read once more before giving up.
      if (!(error instanceof SyntaxError) || attempt >= 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
}
