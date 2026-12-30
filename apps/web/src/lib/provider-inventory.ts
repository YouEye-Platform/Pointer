import { keyConnectionReady, offered, signInConnection } from "@pointer/contracts/offered-providers";
import { api } from "./api";
import { accountConnection, keyConnection, type KeyState } from "./provider-state";

export type Preset = { id: string; label: string; adapter: string; baseUrl: string; auth: string;
  oauthProvider?: string; keyOptional?: boolean; dashboardUrl?: string; provider?: Record<string, unknown>;
  responsesPath?: string; chatCompletionsPath?: string; defaultModel?: string;
  baseUrlChoices?: Array<{ id: string; label: string; baseUrl?: string }>;
  /** The app a provider comes from (an app provider): it goes with the app. */
  app?: AppOfProvider };
/** A provider an app in the Market brings: the app's name and icon, whether it runs, whether the person paused it. */
export type AppOfProvider = { name: string; icon?: string | null; state: "running" | "stopped"; paused: boolean };
type Provider = { name: string; adapter: string; baseUrl: string; hasApiKey: boolean; hasHeaders?: boolean; authMode?: string; disabled: boolean;
  connection?: { setup: boolean; label: string };
  /** What the provider last said about the key, until an answer succeeds: it refused it, or its credit is used up. */
  keyState?: KeyState;
  /** An endpoint the owner added and named (Custom, or from a provider file): it can be saved as a file. */
  custom?: boolean; app?: AppOfProvider };
type Model = { provider: string; id: string; namespaced: string; displayName?: string; displayNameSource?: string };

export type Inventory = { providers: Provider[]; presets: Preset[]; oauth: string[]; models: Model[] };

/** Names for providers the engine names only by id: ones Pointer no longer offers, which usage from before
 *  can still name. */
const KNOWN_NAMES: Record<string, string> = {
  "github-copilot": "GitHub Copilot", "google-antigravity": "Google Antigravity", "meta-muse": "Meta Muse",
  devin: "Devin", kiro: "Kiro", cursor: "Cursor", zed: "Zed", xai: "xAI", kimi: "Kimi", nous: "Nous Portal",
  openai: "ChatGPT",
};

/** A readable form of a bare id: "some-provider" becomes "Some Provider". */
function readableId(id: string) {
  return id.split(/[-_]+/).filter(Boolean).map(word => word === "ai" ? "AI" : word[0].toUpperCase() + word.slice(1)).join(" ") || id;
}

/** A provider's name as people know it. The list already says how each one connects, so a label's
 *  "- Auth", "- API", "(API key)" or "(local)" is dropped. A name the owner chose stays as typed. */
export function providerDisplayName(preset: Pick<Preset, "id" | "label">) {
  const label = preset.label?.trim();
  if (!label || label === preset.id) return KNOWN_NAMES[preset.id] ?? preset.id;
  return label.replace(/\s+[-–—]\s+(Auth|API)$/i, "").replace(/\s+\((API key|local)\)$/i, "") || label;
}

/** The name people know for a provider the server names by its engine name ("openrouter"): its preset's
 *  label ("OpenRouter"), a known sign-in provider's name, or the name as the owner typed it. */
export function providerLabelFrom(presets: Array<Pick<Preset, "id" | "label" | "oauthProvider">>, name: string) {
  const preset = presets.find(row => (row.oauthProvider || row.id) === name) ?? presets.find(row => row.id === name);
  return preset ? providerDisplayName(preset) : KNOWN_NAMES[name] ?? name;
}

/** Whether a provider's engine name is one people know by a name (a preset or a known sign-in provider),
 *  rather than an endpoint the owner added and named. */
export function knownProvider(presets: Array<Pick<Preset, "id" | "oauthProvider">>, name: string) {
  if (name.startsWith("custom-")) return false;
  return presets.some(row => (row.oauthProvider || row.id) === name || row.id === name) || Object.hasOwn(KNOWN_NAMES, name);
}

export async function inventory(): Promise<Inventory> {
  const [providers, choices, oauth, models] = await Promise.all([
    api.get<Provider[]>("/api/connections/providers"),
    api.get<{ providers: Preset[] }>("/api/connections/provider-presets"),
    api.get<{ providers: string[] }>("/api/connections/oauth/providers"),
    api.get<Model[]>("/api/connections/models"),
  ]);
  const presets = [...choices.providers];
  // Endpoints the owner added and named (Custom): no preset or known name of the engine's.
  const custom = new Set(providers.filter(provider => !provider.app && !knownProvider(presets, provider.name)).map(provider => provider.name));
  for (const provider of providers) provider.custom = custom.has(provider.name);
  // The server lists only the sign-ins Pointer offers (@pointer/contracts/offered-providers).
  for (const id of oauth.providers) if (offered(id, "sign-in") && !presets.some(row => row.oauthProvider === id))
    presets.push({ id, label: KNOWN_NAMES[id] ?? readableId(id), adapter: "", baseUrl: "", auth: "oauth", oauthProvider: id });
  for (const provider of providers) if (!presets.some(row => row.id === provider.name || row.oauthProvider === provider.name))
    presets.push({ id: provider.name, label: provider.app?.name ?? provider.name, adapter: provider.adapter, baseUrl: provider.baseUrl, auth: "key",
      ...(provider.app ? { app: provider.app } : {}) });
  for (const preset of presets) preset.label = providerDisplayName(preset);
  await Promise.all(providers.map(async provider => {
    const preset = presets.find(row => (row.oauthProvider || row.id) === provider.name);
    // The same rule as the server's catalog (connectionUsable): a sign-in needs a usable account, a key provider a
    // key, a Custom endpoint nothing.
    if (provider.app) {
      // An app's provider needs nothing from the person: it works while the app runs and they have not paused it.
      provider.connection = provider.app.state === "stopped" ? { setup: true, label: "The app is stopped" }
        : { setup: true, label: provider.app.paused ? "Disabled" : "Connected" };
      return;
    }
    if (signInConnection({ authMode: provider.authMode, preset })) {
      try {
        const result = await api.get<{ accounts?: Parameters<typeof accountConnection>[0] }>(
          `/api/connections/oauth/accounts?provider=${encodeURIComponent(provider.name)}`);
        provider.connection = accountConnection(result.accounts ?? []);
      } catch { provider.connection = { setup: true, label: "Connection status unavailable" }; }
    } else {
      provider.connection = keyConnection(keyConnectionReady({ ...provider, preset, custom: custom.has(provider.name) }), provider);
    }
    if (provider.disabled) provider.connection = { ...provider.connection, label: "Disabled" };
  }));
  return { providers, presets, oauth: oauth.providers, models };
}
