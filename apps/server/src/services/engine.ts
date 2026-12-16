import { resolve } from "node:path";
import { EnginePool, type EngineProcess } from "@pointer/engine";
import { config } from "../config";
import { removeUnofferedConnections } from "./engine-connections";

function positiveInteger(name: string, fallback: number) {
  const value = process.env[name] === undefined ? fallback : Number(process.env[name]);
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
  return value;
}

/** What else each engine start runs, after the removal of connections no longer offered (app providers register here). */
const startHooks: Array<(engine: EngineProcess, owner: string) => Promise<void>> = [];
export function onEngineStart(hook: (engine: EngineProcess, owner: string) => Promise<void>) { startHooks.push(hook); }

// Place this separate account-state root on private persistent storage and
// retain it alongside PostgreSQL during backup and restore.
export const enginePool = new EnginePool(
  resolve(process.env.POINTER_ENGINE_STATE_DIR ?? (config.mode === "managed" ? "/var/lib/pointer/engine" : "./data/engine")),
  positiveInteger("POINTER_ENGINE_PROCESSES", 2),
  positiveInteger("POINTER_ENGINE_IDLE_MS", 300_000),
  // Each start deletes what the owner's engine stores for providers Pointer no longer offers, then puts the owner's
  // app providers right.
  async (engine, owner) => {
    await removeUnofferedConnections(engine).then(() => {}, () => console.log("[pointer] Stored connections of providers no longer offered could not be checked"));
    for (const hook of startHooks) await hook(engine, owner).catch(() => {});
  },
);

export const initialEngineConfig = { providers: {}, defaultProvider: "openai",
  webSearchSidecar: { enabled: false }, visionSidecar: { enabled: false } };
