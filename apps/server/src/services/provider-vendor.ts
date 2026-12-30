import { MODEL_KINDS, type ModelKind } from "./model-kind";
import type { RelayConnection } from "./relay";

/**
 * Providers whose routes besides chat differ from OpenAI's, told by the address of the connection: everything else is
 * taken for a server that answers as OpenAI does (LocalAI, LiteLLM, Speaches, a provider with an OpenAI-style API).
 */
export type Vendor = "openai" | "openrouter" | "xai" | "typesafe" | "server";

const HOSTS: Record<string, Vendor> = {
  "api.openai.com": "openai", "openrouter.ai": "openrouter", "api.x.ai": "xai", "api.grok.com": "xai",
  "api.typesafe.ai": "typesafe",
};

export function connectionVendor(connection: Pick<RelayConnection, "baseUrl">): Vendor {
  const host = new URL(connection.baseUrl).hostname.toLowerCase();
  // OpenAI and TypeSafe answer per region too (eu.api.openai.com, api.us.typesafe.ai).
  return HOSTS[host] ?? (host.endsWith(".api.openai.com") ? "openai" : host.endsWith(".typesafe.ai") ? "typesafe" : "server");
}

/** The APIs whose providers answer OpenAI's other routes at the same address. */
const RELAY_ADAPTERS = new Set(["openai-chat", "openai-responses"]);
/** Sign-ins: the credential is the engine's to refresh, and it is no API key. */
const SIGN_IN_MODES = new Set(["oauth", "forward"]);

/** Whether the relay can use a connection at all: an OpenAI-style API with a key, or none. */
export const relays = (connection: { adapter: string; authMode?: string }) =>
  RELAY_ADAPTERS.has(connection.adapter) && !SIGN_IN_MODES.has(connection.authMode ?? "");

/**
 * Which jobs YouEye AI can pass on over a connection, whatever its models do: a sign-in, and a provider with an API of
 * its own, are the engine's, which chats, and makes videos where the connection says it has OpenAI's route for them
 * (`videoApi`). Screens show the other models with the reason.
 */
export const servedKinds = (connection: { adapter: string; authMode?: string; videoApi?: boolean }): readonly ModelKind[] =>
  relays(connection) ? MODEL_KINDS : connection.videoApi && !SIGN_IN_MODES.has(connection.authMode ?? "") ? ["chat", "video"] : ["chat"];
